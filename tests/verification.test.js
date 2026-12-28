const assert=require('node:assert/strict');
const {QA_CHECKS,qaSignature,qaReady,qaValid,qaBuild}=require('../staff-9k2x/verification.js');
const p={brand:'LG',model:'LRE3193BM',name:'Electric range',category:'oven',desc:'Matte black stainless',specs:{Width:'30 in',Finish:'Matte black'},price:749,stock:1,storageLocation:'Ramona',condition:'New',qaInspectionNotes:'Carton factory-sealed; no operational test performed.',imageUrl:'https://example.com/stock.jpg',internalPhotos:'https://example.com/label.jpg, https://example.com/carton.jpg',stockPhotos:true,imagesAutoPicked:false};
const all=new Set(QA_CHECKS.map(x=>x[0]));
assert(!qaReady(p));
p.verification=qaBuild({},p,all,all,'2026-12-28T00:00:00Z');
assert(qaReady(p));
for (const [field,value,key] of [['model','Other','model'],['imageUrl','https://example.com/wrong.jpg','images'],['internalPhotos','https://example.com/other.jpg','model'],['imagesAutoPicked',true,'images'],['desc','Different description','details'],['condition','Used - Good','condition'],['qaInspectionNotes','','condition'],['stock',0,'availability'],['storageLocation','Other','availability'],['price',1,'pricing']]) {
  const next={...p,[field]:value}; assert(!qaValid(next,key),field); assert(!qaReady(next),field);
  const result={...next,verification:qaBuild(p,next,all,new Set())}; assert(!qaReady(result),field+' must not reapprove');
}
assert(qaReady({...p,specs:{Finish:'Matte black',Width:'30 in'}}));
assert(!qaReady({...p,model:'unknown'}));
assert(!qaReady({...p,stockPhotos:false}));
assert(!qaValid({...p,condition:'New (Open Box)'},'details'));
assert(!qaValid({...p,condition:'New (Open Box)'},'pricing'));
assert(!qaReady({...p,price:0}));
assert(!qaReady({...p,internalPhotos:''}));
assert(!qaReady({...p,imageUrl:''}));
const edited={...p,price:699};
edited.verification=qaBuild(p,edited,all,new Set(['pricing']));
assert(qaReady(edited));
console.log('PASS: unverified imports, exact snapshot checks, edits, photo mismatch, missing data, $1 price and explicit re-review.');
