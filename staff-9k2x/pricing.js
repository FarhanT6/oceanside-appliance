/* Staff-only resale calculator. No per-item data or credentials are bundled here.
 * Private pricing records live in the restricted Inventory database and are held
 * in memory only after the authenticated admin pull. The storefront receives only public fields.
 */
const OAPricing = (() => {
  'use strict';
  const GRADES = Object.freeze({
    'New': [1, .70, .88],
    'New (Open Box)': [.85, .58, .80],
    'Used - Excellent': [.73, .46, .70],
    'Used - Good': [.60, .37, .60],
    'Used - Fair': [.47, .28, .45],
    'Open box': [.85, .58, .80],
    'Scratch/dent': [.74, .44, .65],
    'Refurbished': [.73, .46, .70]
  });
  const DEMAND = Object.freeze({High:[1.02,.14,.12], Standard:[1,.16,.16], Specialty:[.93,.18,.20]});
  const MATCH = ['Exact','Family','Proxy','Weak'];
  const PUBLIC_FIELDS = ['id','name','brand','category','condition','model','price','msrp','refPrice','stock','imageUrl','stockPhotos','desc','specs','badge','badgeText','oldPrice'];
  const memory = new Map();
  const num = v => Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.min(Number(v), 10000000) : 0;
  const str = (v,n=750) => String(v ?? '').slice(0,n);
  const norm = v => str(v,200).trim().toLowerCase().replace(/[^a-z0-9]/g,'');
  function identity(p) {
    const mod = norm(p.model);
    return mod && !['unknown','unidentified','na','none','tbd','modeltoconfirm'].includes(mod) ? 'model:'+mod : 'unidentified:'+norm(p.name);
  }
  function demandFor(p) {
    if (['dryer','washer','refrigerator','freezer'].includes(p.category)) return 'High';
    if (/wall oven|trim kit|trash compactor|downdraft|range hood|fireplace|water heater|built.in microwave|microwave drawer/i.test(p.name||'')) return 'Specialty';
    return 'Standard';
  }
  function evidence(raw={}, p={}) {
    const weights = Array.isArray(raw.weights) ? raw.weights : [0,0,0];
    return {
      retail:num(raw.retail), retailBasis:str(raw.retailBasis,250),
      comparable:num(raw.comparable), compCondition:GRADES[raw.compCondition] ? raw.compCondition : '',
      historicNew:num(raw.historicNew), demand:DEMAND[raw.demand] ? raw.demand : demandFor(p),
      weights:weights.slice(0,3).map(v=>Math.min(num(v),10)).concat([0,0,0]).slice(0,3),
      match:MATCH.includes(raw.match) ? raw.match : 'Weak',
      retailSource:str(raw.retailSource,2000), compSource:str(raw.compSource,2000),
      note:str(raw.note,1200), at:str(raw.at,40), origin:str(raw.origin,50)
    };
  }
  function costs(raw={}) {
    return {acquisition:raw.acquisition === null || raw.acquisition === undefined || raw.acquisition === '' ? null : num(raw.acquisition),
      prep:num(raw.prep), fee:Math.min(num(raw.fee),.99), profit:num(raw.profit)};
  }
  function normalizedModel(raw,p) {
    return {version:1,identity:str(raw.identity||identity(p),220), evidence:evidence(raw.evidence,p), costs:costs(raw.costs)};
  }
  function fromResearch(p, research=p.priceResearch) {
    if (research?.modelKey && research.modelKey!==identity(p)) research=null;
    const grade = GRADES[research?.condition || p.condition];
    const midpoint = research?.low && research?.high ? (num(research.low)+num(research.high))/2 : num(research?.suggested);
    // Only linked price observations are used as current retail/comparable anchors;
    // MSRP is never silently treated as current retail. No observation = no anchor.
    const cs = (research?.comparables || []).filter(c=>num(c.price)>0 && /^https?:\/\//i.test(String(c.url||'')));
    const retail = cs.filter(c=>c.kind==='new retail').sort((a,b)=>a.price-b.price)[0];
    const resale = cs.filter(c=>c.kind==='used sold'||c.kind==='used listing'||c.kind==='refurbished').sort((a,b)=>a.price-b.price);
    const comp = resale.length ? resale[Math.floor((resale.length-1)/2)] : null;
    const compGrade = comp ? (/open.box/i.test(comp.title) ? 'Open box' : /scratch|dent/i.test(comp.title) ? 'Scratch/dent' : comp.kind==='refurbished' ? 'Refurbished' : 'Used - Good') : '';
    return normalizedModel({identity:identity(p),evidence:{
      retail:retail?.price,retailBasis:retail?'Linked research retail ask':'',retailSource:retail?.url,
      comparable:comp?.price,compCondition:compGrade,compSource:comp?.url,
      historicNew:grade && midpoint ? midpoint/grade[0] : 0,
      demand:demandFor(p), weights:[retail ? .55:0, comp ? .75:0, midpoint ? (retail||comp ? .2:1):0],
      match:research?.confidence==='low'||!retail&&!comp?'Weak':'Proxy',
      note:research ? 'Automated research; verify model, availability and condition on source pages before using. Prior estimate normalized to the research condition.' : 'Enter verified retail or comparable asking prices, or run product price research.',
      at:research?.at || '', origin:research?'research':'manual'
    },costs:{}},p);
  }
  function compute(p, model) {
    if (!model || model.identity!==identity(p)) return {status:'stale',listing:null,target:null,lowest:null,marketFloor:null,costFloor:null};
    const e=evidence(model.evidence,p), c=costs(model.costs);
    const floor=c.acquisition===null?null:Math.max(0,Math.ceil(((c.acquisition+c.prep+c.profit)/(1-c.fee))/5-1e-10)*5);
    const grade=GRADES[p.condition];
    if (!grade || p.condition==='For Parts') return {status:'condition',listing:null,target:null,lowest:floor,marketFloor:null,costFloor:floor};
    const [factor,rate,cap]=grade, [d,neg,quick]=DEMAND[e.demand];
    const comps=GRADES[e.compCondition];
    const w=[e.retail>0?e.weights[0]:0,e.comparable>0&&comps?e.weights[1]:0,e.historicNew>0?e.weights[2]:0];
    const total=w.reduce((a,b)=>a+b,0);
    if (!total) return {status:'insufficient',listing:null,target:null,lowest:floor,marketFloor:null,costFloor:floor};
    const base=(e.retail*rate*w[0]+(comps?e.comparable*.88*Math.min(1.25,factor/comps[0])*w[1]:0)+e.historicNew*factor*.88*w[2])/total*d*(e.match==='Proxy'?.95:e.match==='Weak'?.97:1);
    const raw=e.retail>0 ? Math.min(base,e.retail*cap*(1-neg)) : base;
    const step=raw<250?5:raw<1000?10:25;
    const target=Math.max(step,Math.round(raw/step)*step);
    const listing=Math.max(target,Math.min(Math.ceil(target/(1-neg)/step-1e-10)*step,e.retail>0?Math.floor(e.retail*cap/step+1e-10)*step:1000000));
    const marketFloor=Math.floor(target*(1-quick)/step+1e-10)*step;
    const lowest=Math.max(marketFloor,floor??0);
    return {status:lowest>target?'cost-conflict':c.acquisition===null?'cost-missing':'ok',listing,target,lowest,marketFloor,costFloor:floor,step,raw};
  }
  const projectPublic = p=>Object.fromEntries(PUBLIC_FIELDS.filter(k=>p[k]!==undefined && p[k]!=='').map(k=>[k,p[k]]));
  function hydrate(records) {
    memory.clear();
    records.forEach(p=>{if(p.pricingModel && p.pricingModel.version===1)memory.set(p.id,normalizedModel(p.pricingModel,p));});
  }
  function remember(p, model) { memory.set(p.id,normalizedModel(model,p)); }
  function cachedRecord(p) {
    const copy={...p};
    if (copy.pricingModel) copy.pricingHasModel=true;
    delete copy.pricingModel;
    return copy;
  }
  function modelFor(p) {
    if (p.pricingHasModel || p.pricingModel) {
      const cached=memory.get(p.id);
      return cached ? normalizedModel(cached,p) : null;
    }
    return fromResearch(p);
  }
  function clear(){memory.clear();}
  return Object.freeze({GRADES,DEMAND,MATCH,identity,evidence,costs,normalizedModel,fromResearch,compute,projectPublic,cachedRecord,hydrate,remember,modelFor,clear});
})();
if (typeof module!=='undefined'&&module.exports) module.exports=OAPricing;

