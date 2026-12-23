(function(root){
  function fold(s){return s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/đ/gi,'d').toLowerCase();}
  // Only repair the accented glyph that cannot occur in an actual ASCII order ID.
  function repairOrder(s){return typeof s==='string'?s.normalize('NFC').replace(/[óÓ]/g,'6'):s;}
  function extract(text){
    text=text.normalize('NFC');
    const lines=text.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
    const rules={
      artist:/^(?:ten(?:\s+(?:nghe si|ung vien))?|nghe si|artist|nominee|name|candidate)\s*[:：]?\s*(.*)$/i,
      order_id:/^(?:ma\s*(?:don\s*hang|giao\s*dich)|order\s*(?:id|number|no\.?|code)|transaction\s*id)\s*[:：]?\s*(.*)$/i,
      total_after_vote:/^(?:(?:tong\s*diem\s*)?sau\s*(?:binh\s*chon|vote)|total\s*after\s*vot(?:e|ing))\s*[:：]?\s*(.*)$/i,
      voted_at:/^(?:thoi\s*gian(?:\s*(?:binh\s*chon|giao\s*dich))?|ngay\s*(?:binh\s*chon|giao\s*dich)|date\s*(?:and\s*time)?|timestamp|time)\s*[:：]?\s*(.*)$/i
    };
    // Gói điểm chỉ là ranh giới nhãn; không trích xuất hay kiểm tra giá trị.
    const ignoredLabel=/^(?:goi\s*(?:diem|vote)|so\s*luot\s*(?:vote|binh\s*chon)|vote\s*(?:count|quantity)|points\s*package)\s*[:：]?\s*(.*)$/i;
    const result={artist:null,order_id:null,voted_at:null,total_after_vote:null};
    const labels={};
    for(const [key,re] of Object.entries(rules)){
      for(let i=0;i<lines.length;i++){
        const f=fold(lines[i]); const m=f.match(re); if(!m)continue;
        let val=lines[i].slice(f.length-m[1].length).trim();
        if(!val && lines[i+1] && !ignoredLabel.test(fold(lines[i+1])) && !Object.values(rules).some(r=>r.test(fold(lines[i+1]))))val=lines[i+1];
        labels[key]=lines[i];
        if(key==='artist')result[key]=val.replace(/[.。]+$/,'').trim()||null;
        else if(key==='order_id')result[key]=val.match(/#?\s*[\p{L}0-9][\p{L}0-9_-]{4,}/u)?.[0].replace(/\s/g,'')||null;
        else if(key==='total_after_vote'){let n=val.match(/\d[\d.,\s]*/)?.[0];result[key]=n?Number(n.replace(/[^\d]/g,'')):null}
        else {result[key]=val.match(/\b(?:\d{1,2}[\/.\-]\d{1,2}[\/.\-]\d{2,4}|\d{4}-\d{2}-\d{2})(?:\s*[,–-]?\s*\d{1,2}:\d{2}(?::\d{2})?)?|\b\d{1,2}:\d{2}(?::\d{2})?\b/)?.[0]||null;}
        break;
      }
    }
    if(!result.order_id) result.order_id=text.match(/#\s*[\p{L}0-9][\p{L}0-9_-]{4,}/u)?.[0].replace(/\s/g,'')||null;
    const rawOrder=result.order_id;
    result.order_id=repairOrder(rawOrder);
    return {result,labels,rawOrder,success: /thanh\s*toan\s*thanh\s*cong|payment\s*successful/i.test(fold(text))};
  }
  root.VoteExtract={extract,fold,repairOrder}; if(typeof module!=='undefined')module.exports=root.VoteExtract;
})(typeof globalThis!=='undefined'?globalThis:this);
