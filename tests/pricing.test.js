const {test}=require('node:test');
const assert=require('node:assert/strict');
const P=require('../staff-9k2x/pricing.js');
const p={id:'TEST-1',model:'MOCK-42',name:'Example oven',condition:'New (Open Box)',category:'oven',price:500,stock:1};
const m=P.normalizedModel({evidence:{retail:1000,comparable:600,compCondition:'Open box',historicNew:650,weights:[.55,.75,.2],demand:'Standard',match:'Exact'},costs:{}},p);
test('condition affects weighted prices and ordering',()=>{
 const base=P.compute(p,m),used=P.compute({...p,condition:'Used - Good'},m);
 assert(base.listing>=base.target&&base.target>=base.lowest);
 assert(used.listing<base.listing&&used.target<base.target&&used.lowest<base.lowest);
 assert.equal(base.status,'cost-missing');
});
test('zero cost is known; missing cost distinct',()=>{
 assert.equal(P.compute(p,m).costFloor,null);
 assert.equal(P.compute(p,{...m,costs:{acquisition:0}}).costFloor,0);
});
test('profit-protected price and high cost conflict',()=>{
 const high=P.compute(p,{...m,costs:{acquisition:900,prep:20,profit:30,fee:.05}});
 assert.equal(high.costFloor,1000);assert.equal(high.lowest,1000);assert.equal(high.status,'cost-conflict');
 assert.equal(high.target,P.compute(p,m).target);
});
test('changed model, no evidence and for parts cannot make a market recommendation',()=>{
 assert.equal(P.compute({...p,model:'OTHER'},m).status,'stale');
 assert.equal(P.compute({...p,condition:'For Parts'},m).listing,null);
 assert.equal(P.compute(p,P.fromResearch(p,null)).listing,null);
});
test('research uses linked current data and not MSRP',()=>{
 const pr={msrp:5000,low:300,high:500,condition:p.condition,comparables:[{kind:'new retail',price:1000,url:'https://example.com/retail'},{kind:'used listing',price:450,url:'https://example.com/resale'}]};
 const r=P.fromResearch({...p,priceResearch:pr});assert.equal(r.evidence.retail,1000);
 assert.equal(r.evidence.comparable,450);assert.equal(r.evidence.historicNew,400/.85);
});
test('private models hydrate from staff data but are never in either cache or public fields',()=>{
 const rec={...p,pricingModel:{...m,costs:{acquisition:200}},storageLocation:'private'};
 P.hydrate([rec]);const cached=P.cachedRecord(rec);
 assert.equal(P.modelFor(cached).costs.acquisition,200);
 assert(!('pricingModel' in cached));assert(!('pricingModel' in P.projectPublic(rec)));assert(!('pricingHasModel' in P.projectPublic(cached)));assert(!('storageLocation' in P.projectPublic(rec)));
 P.clear();assert.equal(P.modelFor(cached),null);
});
