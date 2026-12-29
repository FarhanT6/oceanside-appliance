/* Marketplace draft formatter. Only approved public-facing item facts enter the
 * draft; never copy website descriptions, the internal inspection notes, research
 * notes, or private pricing model into a marketplace payload. */
const OAMarketplace = (() => {
  'use strict';
  const clean = (v, max=200) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0,max);
  const dollars = n => '$'+Number(n).toLocaleString('en-US',{maximumFractionDigits:0});
  const condition = c => ({
    'New':'New', 'New (Open Box)':'New – Open Box', 'Used - Excellent':'Used – Excellent',
    'Used - Good':'Used – Good', 'Used - Fair':'Used – Fair', 'For Parts':'For Parts'
  })[c] || clean(c,60);
  // Only recognizable customer-facing technical fields. Explicitly exclude
  // labels, dates, pricing, condition, internal notes, stock/store info and costs.
  const publicSpec = /^(?:capacity|(?:total|refrigerator|freezer|oven|washer|dryer|microwave) capacity|size|width|height|depth|dimensions|cutout dimensions|finish|color|colour|fuel(?: type)?|power(?: source)?|voltage|amperage|wattage|installation(?: type)?|mount(?:ing)? type|configuration|type|door(?: style| type)?|burners?|(?:number of|no\.? of) (?:burners|elements|racks|cycles|settings)|elements?|cycles?|wash cycles|dry cycles|features?|special features|controls?|control type|self.clean(?:ing)?|convection|air fry|steam|ice maker|dispenser|handle(?: style)?|material|vent(?:ing| type)?|cfm|noise level|energy star|energy rating|connectivity|smart features|included accessories)$/i;
  const unsafeFact = /\b(?:unknown|unconfirmed|not confirmed|not verified|unverified|not provided|not specified|to verify|to confirm|likely|possibly|probably|assumed|inferred|appears|may be|per (?:[a-z0-9-]+ )?prefix|based on (?:the )?(?:photo|label|prefix))\b/i;
  const unsafePrivate = /\b(?:acquisition cost|cost floor|lowest acceptable|lowest accept|minimum profit|target sale|target price|negotiation floor|internal notes|wholesale cost|staff only)\b/i;
  function specs(p) {
    const entries=Object.entries(p.specs && typeof p.specs==='object'?p.specs:{});
    return entries.map(([k,v])=>[clean(k,80),clean(v,250)]).filter(([k,v])=>publicSpec.test(k)&&v&&!unsafeFact.test(v)&&!unsafePrivate.test(v)).slice(0,12);
  }
  function name(p) {
    let n=clean(p.name,180).replace(/^\s*(?:new in box|new open box|open box|new|used|for parts)\s*[-–—:]?\s+/i,'')
      .replace(/\s*\((?:new in box|new open box|new \(open box\)|new|open box|used|for parts|model to confirm)\)\s*$/i,'').trim();
    const b=clean(p.brand,60);
    if(b && !n.toLowerCase().startsWith(b.toLowerCase()))n=b+' '+n;
    return n.trim();
  }
  function facts(p) {
    const product=name(p);
    const model=clean(p.model,80), brand=clean(p.brand,60), grade=condition(p.condition);
    // Buyer-facing notes are a distinct explicit input, never copied from
    // qaInspectionNotes / desc. Verify the notes before publishing; block obvious private phrases.
    const notes=String(p.marketplaceNotes??'').trim().slice(0,1200);
    const blockedNotes=unsafePrivate.test(notes);
    const key=v=>v.toLowerCase().replace(/[^a-z0-9]/g,'');
    const suffix=model&&!key(product).includes(key(model))?' – '+model:'';
    const title=(product.slice(0,Math.max(1,70-suffix.length)).trim()+suffix).slice(0,70).trim();
    return {title, product, model, brand, grade, specs:specs(p), notes:blockedNotes?'':notes, blockedNotes};
  }
  function format(p, price, {asIs=true}={}) {
    const f=facts(p);
    const details=[f.product,[f.brand,f.model?'Model '+f.model:''].filter(Boolean).join(' · '),f.grade?'Condition: '+f.grade:'',
      Number.isFinite(price)&&price>1?'Price: '+dollars(price):''].filter(Boolean);
    const highlights=f.specs.map(([k,v])=>k+': '+v);
    const body=[details.join('\n'),highlights.length?'Features and details:\n'+highlights.map(v=>'• '+v).join('\n'):'',f.notes,
      'Pickup in Oceanside. Message me with any questions.',asIs?'Sold as-is.':''].filter(Boolean).join('\n\n');
    return {title:f.title, body, price:Number.isFinite(price)&&price>1?Math.round(price):null, blockedNotes:f.blockedNotes};
  }
  function plan(p, calc, opts) {
    const eligible=!!calc && ['ok','cost-missing'].includes(calc.status) && Number.isFinite(calc.listing) && calc.listing>1;
    const draft=format(p,eligible?calc.listing:null,opts);
    return {...draft, ready:eligible&&!draft.blockedNotes, status:draft.blockedNotes?'private-notes':calc?.status||'locked'};
  }
  return Object.freeze({facts,format,plan});
})();
if(typeof module!=='undefined'&&module.exports)module.exports=OAMarketplace;
