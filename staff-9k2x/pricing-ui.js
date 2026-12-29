/* Integrates the calculator in Inventory and Product Editor, without publishing
 * negotiation information or silently replacing the public price. */
function pricingMoney(value) {
  return value==null?'—':'$'+Number(value).toLocaleString('en-US',{maximumFractionDigits:0});
}
function pricingStateText(calc,model) {
  if (!model) return 'Private pricing not loaded — connect Google Sheets and refresh.';
  if (calc.status==='stale') return 'Model changed. Reset evidence and research this model before using a price.';
  if (calc.status==='condition') return 'For-parts units require individual valuation. A cost floor may still be calculated.';
  if (calc.status==='insufficient') return 'No reliable price anchor. Enter retail/comparable data or research the model.';
  if (calc.status==='cost-conflict') return 'Cost floor exceeds the market target. Review costs or market evidence before listing.';
  if (calc.status==='cost-missing') return 'Acquisition cost not entered — minimum is market-based only.';
  return 'Minimum incorporates your acquisition, preparation, fees and minimum profit.';
}
function pricingAllowed(){return document.getElementById('adminLoginScreen')?.style.display==='none'&&sheetsState==='ok'&&!!getAdminKey();}
// The only marketplace price is the verified calculator's recommended ask.
// A missing/stale model or cost conflict blocks preparation, never falls back to
// the website asking price, a $1 placeholder or the private negotiation floor.
function marketplaceDraft(p, opts={}, overrideModel) {
  const model=pricingAllowed() ? (overrideModel===undefined ? (p.pricingModel || OAPricing.modelFor(p)) : overrideModel) : null;
  return OAMarketplace.plan(p,model?OAPricing.compute(p,model):null,opts);
}
function marketplaceStatus(draft) {
  if(draft.status==='private-notes')return 'Remove confidential information from buyer-facing notes.';
  return ({locked:'Connect Google Sheets and refresh.',stale:'Model changed; confirm fresh price evidence.',condition:'For-parts item needs individual valuation.',insufficient:'Research or enter market evidence.', 'cost-conflict':'Cost floor exceeds target; resolve the pricing conflict.'})[draft.status] || 'Recommended listing price will be used on the marketplaces.';
}
function pricingInline(p) {
  if (!pricingAllowed()) return '';
  const model=OAPricing.modelFor(p), c=model?OAPricing.compute(p,model):null;
  if (!c||!c.listing) return '<div class="inv-range none">Pricing: '+(model?'needs evidence':'locked')+'</div>';
  return '<div class="inv-range pricing-inline">Rec. '+pricingMoney(c.listing)+' · target '+pricingMoney(c.target)+' · min '+pricingMoney(c.lowest)+'</div>';
}
function pricingEditorMarkup(){
  return '<section class="pricing-panel span2" id="pePricingPanel" aria-label="Private pricing model"></section>';
}
function bindPricingEditor(m,p,getResearch) {
  const panel=m.$('#pePricingPanel');
  const initial=OAPricing.modelFor(p);
  let model=initial?OAPricing.normalizedModel(initial,p):null;
  let changed=false;
  const val=s=>m.$(s)?.value?.trim()||'';
  const current=()=>({...p, name:val('#pe-name'),brand:val('#pe-brand'),model:val('#pe-model'),category:val('#pe-category'),condition:val('#pe-condition')});
  const field=(label,id,value,type='number',attrs='')=>'<label class="af"><span class="af-label">'+esc(label)+'</span><input id="'+id+'" type="'+type+'" '+attrs+' value="'+esc(value??'')+'"></label>';
  function draw(){
    if (!pricingAllowed() || !model){
      panel.innerHTML='<div class="pricing-heading"><strong>Pricing model</strong><span class="pricing-private">Staff only</span></div><p class="hint">'+esc(!model?'Private pricing is not loaded. Connect Google Sheets and refresh.':'Connect to Google Sheets to view or save private pricing.')+'</p>';
      return;
    }
    const e=model.evidence,c=model.costs;
    panel.innerHTML='<div class="pricing-heading"><strong>Pricing model</strong><span class="pricing-private">Staff only</span></div>'+
      '<div class="pricing-results" aria-live="polite"><div><span>Recommended listing</span><strong data-pm="listing">—</strong></div><div><span>Target sale</span><strong data-pm="target">—</strong></div><div><span>Lowest accept</span><strong data-pm="lowest">—</strong></div></div>'+
      '<div class="pricing-status" id="pm-status" role="status"></div><div class="pricing-fields">'+
      field('Acquisition cost ($)','pm-acq',c.acquisition,'number','min="0" step=".01" placeholder="Not entered"')+
      field('Preparation / other cost ($)','pm-prep',c.prep,'number','min="0" step=".01"')+
      field('Minimum profit ($)','pm-profit',c.profit,'number','min="0" step=".01"')+
      field('Selling fees (%)','pm-fee',c.fee*100,'number','min="0" max="99" step=".01"')+
      '</div><div class="pricing-note" id="pm-breakdown"></div>'+
      '<button type="button" class="card-btn primary" id="pm-apply">Use recommended listing price</button> <span class="hint">The marketplace draft uses the recommendation automatically after verification. This button also fills the website asking price.</span>'+
      '<details class="pricing-evidence"><summary>Market evidence &amp; assumptions</summary><p class="hint">'+esc([e.match,e.at?e.at.slice(0,10):'',e.origin].filter(Boolean).join(' · '))+'</p>'+
      '<div class="pricing-fields">'+
      field('Current retail anchor ($)','pm-retail',e.retail||'','number','min="0" step=".01" placeholder="No verified price"')+
      field('Comparable asking price ($)','pm-comp',e.comparable||'','number','min="0" step=".01" placeholder="No comparable"')+
      '<label class="af"><span class="af-label">Comparable condition</span><select id="pm-grade"><option value="">Unknown</option>'+options(Object.keys(OAPricing.GRADES),e.compCondition)+'</select></label>'+
      '<label class="af"><span class="af-label">Demand</span><select id="pm-demand">'+options(Object.keys(OAPricing.DEMAND),e.demand)+'</select></label>'+
      field('Prior ask (new-grade equivalent $)','pm-prior',e.historicNew||'','number','min="0" step=".01"')+
      '<label class="af"><span class="af-label">Evidence match</span><select id="pm-match">'+options(OAPricing.MATCH,e.match)+'</select></label>'+
      field('Retail evidence URL','pm-retail-url',e.retailSource,'url')+
      field('Comparable evidence URL','pm-comp-url',e.compSource,'url')+
      field('Retail weight','pm-wr',e.weights[0],'number','min="0" max="10" step=".01"')+
      field('Comparable weight','pm-wc',e.weights[1],'number','min="0" max="10" step=".01"')+
      field('Prior weight','pm-wh',e.weights[2],'number','min="0" max="10" step=".01"')+
      '</div><p class="hint">'+esc([e.retailBasis,e.note].filter(Boolean).join(' · '))+'</p>'+
      '<div class="pricing-links">'+[e.retailSource,e.compSource].filter(x=>/^https?:\/\//i.test(x)).map((x,i)=>'<a href="'+esc(x)+'" target="_blank" rel="noopener noreferrer">Source '+(i+1)+'</a>').join('')+'</div>'+
      '<button type="button" class="card-btn" id="pm-research">Use latest price research</button> <button type="button" class="card-btn" id="pm-reset">Reset evidence for current model</button>'+
      '<p class="hint">Model: condition-adjusted weighted retail, comparable and prior estimates, adjusted for demand. 14–18% negotiation cushion and 12–20% quick-sale discount. Cost floor = (cost + prep + minimum profit) ÷ (1 − fee).</p></details>';
    refresh();
  }
  const get=id=>panel.querySelector('#'+id);
  function read() {
    if (!model || !get('pm-acq')) return model;
    const value=id=>get(id).value.trim(), n=id=>Number(value(id)||0);
    const prior=model.evidence;
    model=OAPricing.normalizedModel({...model,evidence:{...prior,
       retail:n('pm-retail'),comparable:n('pm-comp'),compCondition:value('pm-grade'),historicNew:n('pm-prior'),
       demand:value('pm-demand'), match:value('pm-match'),retailSource:value('pm-retail-url'),compSource:value('pm-comp-url'),
       weights:[n('pm-wr'),n('pm-wc'),n('pm-wh')]
    },costs:{acquisition:value('pm-acq')===''?null:n('pm-acq'),prep:n('pm-prep'),profit:n('pm-profit'),fee:n('pm-fee')/100}},current());
    return model;
  }
  function valid() {
    return [...panel.querySelectorAll('input[type=number],input[type=url]')].every(el=>el.checkValidity());
  }
  function refresh(){
    if(!model||!get('pm-acq'))return;
    // An empty model can follow a newly typed identity automatically. Once it
    // contains research, require an explicit reset before reusing another model.
    if(!model.evidence.retail&&!model.evidence.comparable&&!model.evidence.historicNew)model.identity=OAPricing.identity(current());
    read();
    const calc=OAPricing.compute(current(),model);
    panel.querySelectorAll('[data-pm]').forEach(el=>el.textContent=pricingMoney(calc[el.dataset.pm]));
    const status=get('pm-status');
    status.textContent=valid()?pricingStateText(calc,model):'Check invalid or negative pricing inputs.';
    status.classList.toggle('warning',!valid()||['stale','condition','insufficient','cost-conflict'].includes(calc.status));
    get('pm-breakdown').textContent='Market floor '+pricingMoney(calc.marketFloor)+' · Cost floor '+pricingMoney(calc.costFloor);
    get('pm-apply').disabled=!valid()||!calc.listing||!['ok','cost-missing'].includes(calc.status);
    panel.dispatchEvent(new CustomEvent('marketplace-pricing-change',{bubbles:true}));
  }
  panel.addEventListener('input',e=>{
    if(!e.target.id?.startsWith('pm-'))return;
    changed=true;
    const defaults={'pm-retail':['pm-wr',.55],'pm-comp':['pm-wc',.75],'pm-prior':['pm-wh',.2]};
    if(defaults[e.target.id]&&Number(e.target.value)>0){const [id,w]=defaults[e.target.id];if(Number(get(id).value)===0)get(id).value=w;}
    refresh();
  });
  panel.addEventListener('change',e=>{if(e.target.id?.startsWith('pm-')){changed=true;refresh();}});
  panel.addEventListener('click',e=>{
    if(e.target.closest('#pm-apply')){
      const c=OAPricing.compute(current(),read());
      if(!valid()||!c.listing||!['ok','cost-missing'].includes(c.status))return;
      m.$('#pe-price').value=c.listing;
      m.$('#pe-price').classList.add('ai-filled');
      changed=true;
      showAdminToast('Recommended public price filled in — save to apply.');
    }
    if(e.target.closest('#pm-research')){
      const pr=getResearch();
      if(!pr||!pr.suggested&&!pr.low&&!(pr.comparables||[]).length)return showAdminToast('No price research yet. Run research first.');
      if(pr.modelKey && pr.modelKey!==OAPricing.identity(current()))return showAdminToast('Research belongs to another model. Run it again.');
      if(!pr.modelKey && model.identity!==OAPricing.identity(current()))return showAdminToast('Confirm the new model and run fresh research first.');
      if(!confirm('Replace the market anchors with the latest research? Your acquisition and other costs will be kept.'))return;
      model={...OAPricing.fromResearch(current(),pr),costs:read().costs};changed=true;draw();
    }
    if(e.target.closest('#pm-reset')){
      if(!confirm('Clear the existing market anchors for this product? Your acquisition and other costs will be kept.'))return;
      model=OAPricing.normalizedModel({identity:OAPricing.identity(current()),evidence:{},costs:read().costs},current());changed=true;draw();
    }
  });
  for(const id of ['#pe-condition','#pe-model','#pe-name','#pe-category']){m.$(id).addEventListener('input',refresh);m.$(id).addEventListener('change',refresh);}
  draw();
  return {
    // Existing private data is never overwritten while locked. A condition-only
    // edit recalculates from the same immutable anchors, and doesn't need a new record.
    previewModel(){return pricingAllowed()&&model&&get('pm-acq')&&valid()?read():null;},
    async prepare(product) {
      if(!pricingAllowed()||!model||!get('pm-acq'))return null;
      if(!valid())throw new Error('Check invalid pricing model inputs.');
      read();
      if(!changed && p.pricingHasModel)return null;
      // For non-seeded new items keep automatic research usable after import; when
      // no evidence/cost changed, don't create an empty private record.
      if(!changed&&!model.evidence.retail&&!model.evidence.comparable&&!model.evidence.historicNew&&model.costs.acquisition===null)return null;
      return OAPricing.normalizedModel(model,product);
    },
    researchUpdated(pr){
      // A new product without saved evidence should immediately use fresh research.
      // Curated or manually modified records never lose their anchors automatically.
      if(model&&!p.pricingHasModel&&!changed && pr){model={...OAPricing.fromResearch(current(),pr),costs:model.costs};changed=true;draw();}
    }
  };
}
function openPricingOverview(){
  if(!pricingAllowed())return showAdminToast('Connect Google Sheets and refresh to unlock private pricing.');
  const m=openAdminModal({title:'Inventory pricing',size:'wide',body:
    '<div class="pricing-overview"><div class="pricing-overview-top"><p class="hint">Staff only. Marketplace drafts use the verified recommendation. Website asking prices stay unchanged unless you explicitly apply one.</p><button class="card-btn" type="button" id="pmImport">Import research</button></div><input type="search" id="pmSearch" class="pricing-search" placeholder="Search by product or model" aria-label="Search pricing"><div id="pmTotals" class="pricing-results"></div><div class="pricing-table-wrap"><table class="admin-table pricing-table"><thead><tr><th>Product</th><th>Condition</th><th>Public ask</th><th>Listing</th><th>Target</th><th>Lowest</th><th>Cost</th><th>Evidence</th></tr></thead><tbody id="pmRows"></tbody></table></div></div>'});
  function render(){
    const q=m.$('#pmSearch').value.trim().toLowerCase();
    const rows=getInventory().filter(p=>Number(p.stock)>0);
    const items=rows.map(p=>{const model=OAPricing.modelFor(p);return {p,model,calc:model?OAPricing.compute(p,model):{}};});
    const sum=k=>items.reduce((acc,x)=>acc+(x.calc[k]||0)*Number(x.p.stock),0);
    const priced=items.filter(x=>x.calc.listing!=null).length;
    m.$('#pmTotals').innerHTML=['listing','target','lowest'].map((k,i)=>'<div><span>'+['Listing total','Target total','Lowest total'][i]+'</span><strong>'+pricingMoney(sum(k))+'</strong></div>').join('')+'<span class="hint pricing-count">'+priced+' of '+rows.length+' in-stock records priced; provisional pending inspection.</span>';
    m.$('#pmRows').innerHTML=items.filter(x=>!q||[x.p.name,x.p.model,x.p.brand,x.p.condition].some(v=>String(v||'').toLowerCase().includes(q))).map(({p,model,calc:c})=>'<tr><td><button class="inv-name" data-edit-price="'+esc(p.id)+'">'+esc(p.name)+'</button><div class="hint">'+esc(p.model||'Model needed')+'</div></td><td>'+esc(p.condition)+'</td><td>'+pricingMoney(p.price||null)+'</td><td><strong>'+pricingMoney(c.listing)+'</strong></td><td>'+pricingMoney(c.target)+'</td><td>'+pricingMoney(c.lowest)+'</td><td>'+pricingMoney(model?.costs.acquisition)+'</td><td>'+esc(!model?'Locked':c.status==='stale'?'Model changed':c.status==='cost-conflict'?'Cost conflict':model.evidence.match)+'</td></tr>').join('');
  }
  m.$('#pmSearch').addEventListener('input',render);m.$('#pmRows').addEventListener('click',e=>{const b=e.target.closest('[data-edit-price]');if(b){const id=b.dataset.editPrice;m.close();openProductEditor(id);}});
  m.$('#pmImport').addEventListener('click',()=>{m.close();openPricingImport();});
  render();
}
function openPricingImport() {
  if(!pricingAllowed())return showAdminToast('Connect Google Sheets and refresh before importing pricing research.');
  const m=openAdminModal({title:'Import private pricing research',body:'<p class="hint">Paste pricing research JSON keyed by product ID. Existing acquisition costs are preserved. No public pricing, product condition, photos or stock will change.</p><label class="af"><span class="af-label">Research JSON</span><textarea id="pmImportData" rows="9" spellcheck="false" placeholder="Paste research array"></textarea></label><div class="pricing-status" id="pmImportResult" role="status"></div>',footer:'<button class="card-btn" data-am-close>Cancel</button><button class="card-btn primary" id="pmImportSave">Import research</button>'});
  m.$('#pmImportSave').addEventListener('click',async()=>{
    const b=m.$('#pmImportSave'),out=m.$('#pmImportResult');
    let rows;try{rows=JSON.parse(m.$('#pmImportData').value);}catch{return out.textContent='Invalid JSON.';}
    if(!Array.isArray(rows)||!rows.length||rows.length>500)return out.textContent='Provide a non-empty array of at most 500 inventory records.';
    b.disabled=true;out.textContent='Checking inventory and research…';
    try {
      // Re-read authenticated data so the import cannot overwrite stale costs or attach
      // a model's evidence to another appliance. No arbitrary fields are accepted.
      const {data}=await apiPost('admin_pull');const inventory=data.inventory||[];
      OAPricing.hydrate(inventory);
      const byId=new Map(inventory.map(p=>[p.id,p])), seen=new Set(), updates=[], staged=[], skipped=[];
      for(const r of rows){
        if(!r||typeof r.id!=='string'||seen.has(r.id)||!r.evidence){skipped.push('invalid or duplicate ID');continue;}seen.add(r.id);
        const p=byId.get(r.id);
        if(!p||OAPricing.identity(p)!==OAPricing.identity({name:r.name,model:r.model})){skipped.push(r.id+' (identity changed or missing)');continue;}
        const old=OAPricing.modelFor(p);
        if(!old){skipped.push(r.id+' (locked)');continue;}
        const model=OAPricing.normalizedModel({identity:OAPricing.identity(p),evidence:r.evidence,costs:old.costs},p);
        if(!OAPricing.compute(p,model).listing){skipped.push(r.id+' (no usable anchors or condition)');continue;}
        updates.push({id:p.id,pricingModel:model});staged.push({p,model});
      }
      if(!updates.length){out.textContent='Nothing imported. '+skipped.join('; ');return;}
      out.textContent='Saving '+updates.length+' private pricing records…';
      if(!await saveRemote('inventory',updates,'Import private pricing research')){out.textContent='Import failed. No local updates were applied. Refresh and retry.';return;}
      const {data:confirmed}=await apiPost('admin_pull');
      const verify=new Map((confirmed.inventory||[]).map(p=>[p.id,p.pricingModel]));
      const count=staged.filter(x=>JSON.stringify(verify.get(x.p.id))===JSON.stringify(x.model)).length;
      OAPricing.hydrate(confirmed.inventory||[]);
      setStore('inventory',confirmed.inventory||[]);syncStorefront();renderInventorySafely();renderDashboard();
      m.$('#pmImportData').value='';
      out.textContent='Verified '+count+' of '+updates.length+' private records saved. '+(skipped.length?'Skipped '+skipped.length+': '+skipped.join('; '):'All matched. Public prices unchanged.');
      b.textContent='Import another batch';
    }catch(err){out.textContent='Import could not be verified: '+String(err.message||err);}
    finally{b.disabled=false;}
  });
}

