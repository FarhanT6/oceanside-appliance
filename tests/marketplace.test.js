const {test}=require('node:test');
const assert=require('node:assert/strict');
const P=require('../staff-9k2x/pricing.js');
const M=require('../staff-9k2x/marketplace.js');
global.OAMarketplace=M;
// Test the QA gate with the same draft plan as staff UI; the real UI additionally
// requires an authenticated, current Sheets connection.
global.marketplaceDraft=p=>M.plan(p,p.pricingModel?P.compute(p,p.pricingModel):null);
const Q=require('../staff-9k2x/verification.js');
const p={id:'MOCK-1',name:'Whirlpool Example Electric Dryer (New in Box)',brand:'Whirlpool',
  model:'MOCK-42',category:'dryer',condition:'New (Open Box)',price:1,stock:1,storageLocation:'private aisle',
  desc:'Old website copy should never show up.',qaInspectionNotes:'Private inspection record. Do not publish.',
  imageUrl:'https://example.com/actual.jpg',internalPhotos:'https://example.com/actual.jpg',
  specs:{Capacity:'7.4 cu ft',Finish:'Chrome shadow',Fuel:'Electric',Serial:'PRIVATE-SERIAL',Cost:'$75',Features:'Likely steam',Voltage:'240V (per MOCK prefix)',Label:'label date'},
  marketplaceNotes:'Box opened for inspection; small mark on side.'};
const model=P.normalizedModel({evidence:{retail:1000,comparable:700,compCondition:'Open box',weights:[.65,.35,0],demand:'High',match:'Exact'},costs:{acquisition:110}},p);
const full={...p,pricingModel:model};
const all=new Set(Q.QA_CHECKS.map(x=>x[0]));
const verify=(before,next,touched=all)=>({...next,verification:Q.qaBuild(before,next,all,touched,'2026-12-28T00:00:00Z')});
test('draft uses recommendation, not public price, and separate customer-facing facts',()=>{
  const d=global.marketplaceDraft(full),c=P.compute(full,model);
  assert.equal(d.price,c.listing);
  assert(d.ready);assert(d.body.includes('Price: $'+c.listing.toLocaleString('en-US')));
  assert(d.body.includes('Capacity: 7.4 cu ft'));assert(d.body.includes('Box opened for inspection'));assert(d.title.includes('MOCK-42'));
  assert(d.body.includes('Condition: New – Open Box'));assert(!d.title.includes('New in Box'));
  for(const v of ['Old website copy','Private inspection','private aisle','PRIVATE-SERIAL','$75','Likely steam','per MOCK prefix','Acquisition','Target','Lowest','Oceanside Appliance'])assert(!d.body.includes(v),v);
  assert.notEqual(d.price,p.price);assert(!('target' in d));assert(!('lowest' in d));
});
test('verification checks exact recommended ask even when website ask is $1',()=>{
  const checked=verify(full,full);
  assert(Q.qaReady(checked));
  assert(Q.qaValid({...checked,price:899},'pricing')); // marketplace amount is not public asking price
  const changed={...checked,condition:'Used - Good'};
  assert(!Q.qaReady(changed));assert(!Q.qaValid(changed,'pricing'));assert(!Q.qaValid(changed,'details'));
  assert(!Q.qaValid({...checked,marketplaceNotes:'Updated defect'},'details'));
  assert(!Q.qaReady({...checked,stock:0}));
});
test('price research change invalidates previous price signoff and requires review',()=>{
  const checked=verify(full,full);
  const rec={...checked,pricingModel:P.normalizedModel({evidence:{retail:1800,weights:[1,0,0],demand:'High',match:'Exact'},costs:{}},full)};
  assert(!Q.qaValid(rec,'pricing'));
  assert(!Q.qaReady(verify(checked,rec,new Set())));
  assert(Q.qaReady(verify(checked,rec,new Set(['pricing']))));
});
test('checks fail closed with missing evidence, stale model, cost conflict or private note',()=>{
  for(const b of [{...full,pricingModel:null},{...full,model:'OTHER'},{...full,pricingModel:{...model,costs:{acquisition:2000}}},{...full,marketplaceNotes:'Target sale $400'}]){
    const draft=global.marketplaceDraft(b);
    assert(!draft.ready);
    assert(!Q.qaReady(verify(b,b)));
    assert(!draft.body.includes('Target sale $400'));
  }
});
test('signature is built from a new model saved during same verified edit',()=>{
  const old={...full,pricingModel:{...model,evidence:{} }};
  const checked=verify(old,full);
  assert(Q.qaReady(checked));
  assert.equal(Q.qaSignature(checked,'pricing'),Q.qaSignature(full,'pricing'));
});
test('unverified imported record remains blocked and private fields excluded from storefront',()=>{
  const d=global.marketplaceDraft(full);
  assert(d.ready);assert(!Q.qaReady(full));
  const publicProduct=P.projectPublic(full);
  for(const k of ['marketplaceNotes','pricingModel','qaInspectionNotes','verification'])assert(!Object.hasOwn(publicProduct,k));
});
