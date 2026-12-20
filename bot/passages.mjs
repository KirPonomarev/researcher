import { clean, prose } from './sources.mjs';

// Keep the excerpt boundaries from sources.mjs. Never create a quotation by
// joining two non-adjacent windows, even when both belong to the same page.
function* sections(text) {
  for (const window of text.split('\n[…]\n')) {
    let remaining=clean(window);
    while (remaining.length>420) {
      const sentence=remaining.slice(0,421).match(/^.{62,418}?[.!?…](?=\s)/u);
      let end=sentence?.[0].length || remaining.lastIndexOf(' ',420);
      if (end<62) end=/[\uD800-\uDBFF]/u.test(remaining[419]) ? 419 : 420;
      yield remaining.slice(0,end);
      remaining=remaining.slice(end).trimStart();
    }
    if (remaining) yield remaining;
  }
}

// Only the arbiter receives numbered text. The map and the source documents
// never come back from the model. A reference identifies exactly one document.
export function numberPassages(documents) {
  const index=new Map();
  const numbered=documents.map(doc=>{
    const lines=[];
    let part=0;
    for (const quote of sections(doc.text)) {
      if (quote.length<12) continue;
      const key='D'+doc.id+'P'+(++part);
      index.set(key,{doc,quote});
      lines.push('['+key+'] '+quote);
    }
    return {...doc,text:lines.join('\n')};
  });
  return {numbered,index};
}

export function checkCitations(items,documents,index) {
  const claims=[], rejected=[];
  if (!Array.isArray(items)) return {claims,rejected};
  items.forEach((item,i)=>{
    const claim=prose(item?.claim);
    const ref=clean(item?.passage).toUpperCase();
    const passage=ref && index?.get(ref);
    // Older checkpoints can supply a literal quote and a numeric document ID.
    // A bad reference must never fall back to another source or a fuzzy match.
    const doc=ref ? passage?.doc : documents.find(d=>d.id===item?.id);
    const quote=clean(item?.quote) || passage?.quote || '';
    if (!doc || !claim || quote.length<12 || (item.id!=null && doc.id!==item.id)
        || (passage && !passage.quote.includes(quote))
        || !doc.text.split('\n[…]\n').some(part=>clean(part).includes(quote))) {
      rejected.push(i+1);
      return;
    }
    claims.push({claim,quote,url:doc.url,title:doc.title,date:doc.date,digest:doc.digest,
      upload:doc.upload,author:doc.author,via:doc.via});
  });
  return {claims,rejected};
}
