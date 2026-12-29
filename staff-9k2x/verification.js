// Staff-only inventory verification. Checks are tied to the exact values reviewed,
// not a free-floating boolean: imports, edits, stock changes and re-research invalidate them.
const QA_CHECKS = [
  ['model','Model & brand','Compare the actual rating/carton label with the recorded model, including suffix.'],
  ['images','Photo match','Check every website image and actual-unit photo against the model, finish and same unit. Stock images must be labeled.'],
  ['details','Title & specifications','Verify model-specific size, configuration, finish, and the separate buyer-facing marketplace description.'],
  ['condition','Physical condition','Confirm sealed/new, open box, used or parts; document packaging, defects, accessories and any test performed.'],
  ['availability','Availability & location','Physically confirm the unit count, location, and not sold or reserved.'],
  ['pricing','Marketplace asking price','Review the recommended listing price shown in the marketplace preview. This is the price carried to OfferUp and Craigslist.'],
];
const qaStr = v => String(v ?? '').trim();
const qaUrls = v => [...new Set(qaStr(v).split(/[\s,]+/).filter(u => /^https?:\/\//i.test(u)))];
const qaSpecs = p => Object.entries(p.specs || {}).sort(([a],[b]) => a.localeCompare(b)).map(([k,v]) => [qaStr(k),qaStr(v)]);
function qaSignature(p, key) {
  const identity = [qaStr(p.brand), qaStr(p.model)];
  const web = qaUrls(p.imageUrl), actual = qaUrls(p.internalPhotos);
  const signatures = {
    model: [...identity, actual],
    images: [...identity, web, actual, !!p.stockPhotos, !!p.imagesAutoPicked],
    details: [...identity, qaStr(p.name), qaStr(p.category), qaStr(p.condition), qaStr(p.desc), qaSpecs(p), OAMarketplace.facts(p)],
    condition: [...identity, qaStr(p.condition), actual, qaStr(p.qaInspectionNotes)],
    availability: [...identity, Number(p.stock), qaStr(p.storageLocation)],
    pricing: [...identity, qaStr(p.condition), marketplaceDraft(p).price],
  };
  return JSON.stringify(signatures[key]);
}
function qaEligible(p,key) {
  const identity = !!qaStr(p.model) && !!qaStr(p.brand) && !/^(unknown|unidentified|n\/a|none|tbd)$/i.test(qaStr(p.brand)) && !/^(unknown|unidentified|n\/a|none|tbd)$/i.test(qaStr(p.model));
  if (!identity) return false;
  switch (key) {
    case 'model': return qaUrls(p.internalPhotos).length > 0;
    case 'images': return qaUrls(p.imageUrl).length > 0 && qaUrls(p.internalPhotos).length > 0 && !p.imagesAutoPicked && (!!p.stockPhotos || qaUrls(p.imageUrl).every(u => qaUrls(p.internalPhotos).includes(u)));
    case 'details': return !!qaStr(p.name) && !!qaStr(p.category) && !OAMarketplace.facts(p).blockedNotes;
    case 'condition': return /^(New|New \(Open Box\)|Used - (Excellent|Good|Fair)|For Parts)$/.test(qaStr(p.condition)) && !!qaStr(p.qaInspectionNotes);
    case 'availability': return Number.isInteger(Number(p.stock)) && Number(p.stock)>0 && !!qaStr(p.storageLocation);
    case 'pricing': return marketplaceDraft(p).ready;
    default: return false;
  }
}
function qaValid(p,key) {
  const check = p.verification?.version === 1 && p.verification.checks?.[key];
  return !!(check && check.verifiedAt && qaEligible(p,key) && check.signature === qaSignature(p,key));
}
function qaMissing(p) { return QA_CHECKS.filter(([key]) => !qaValid(p,key)); }
function qaReady(p) { return qaMissing(p).length === 0; }
function qaBuild(p,next,requested,touched,now=new Date().toISOString()) {
  const checks = {};
  for (const [key] of QA_CHECKS) {
    if (!requested.has(key) || !qaEligible(next,key)) continue;
    if (qaValid(p,key) && qaSignature(p,key) === qaSignature(next,key)) checks[key] = p.verification.checks[key];
    else if (touched.has(key)) checks[key] = { signature: qaSignature(next,key), verifiedAt: now, source: 'Staff review' };
  }
  return { version: 1, checks };
}
function qaEditorMarkup(p) {
  const count = QA_CHECKS.length - qaMissing(p).length;
  const source = p.imageSources ? '<p class="hint">Image source: '+esc(p.imageSources)+'</p>' : '';
  return `<section class="af span2 qa-panel"><div class="af-label">Inventory verification <strong>${count}/6 confirmed</strong></div>
    <p class="hint">Check only what you have personally verified. Review the marketplace preview as well as the actual item. When all six checks pass and you save, the item is ready for posting. Changes invalidate affected checks.</p>
    ${p.qaReviewNotes ? '<div class="qa-note"><strong>Audit / physical follow-up</strong><p>'+esc(p.qaReviewNotes)+'</p></div>' : ''}
    ${source}
    <label class="af"><span class="af-label">Physical inspection notes (staff only)</span><textarea id="qa-inspection" rows="3" placeholder="Factory seal, prior use, damage, test performed, accessories…">${esc(p.qaInspectionNotes)}</textarea></label>
    ${QA_CHECKS.map(([key,label,help]) => `<label class="qa-check"><input type="checkbox" data-qa-check="${key}" ${qaValid(p,key)?'checked':''}><span><strong>${label}</strong><small>${help}</small></span></label>`).join('')}
    <p class="hint">For a previously checked field that has changed, uncheck and recheck only after verifying the new value. The recommended marketplace asking price must be valid; a $1 or website-only price is not a substitute.</p>
    </section>`;
}
if (typeof module !== 'undefined') module.exports={QA_CHECKS,qaSignature,qaEligible,qaValid,qaMissing,qaReady,qaBuild,qaUrls};
