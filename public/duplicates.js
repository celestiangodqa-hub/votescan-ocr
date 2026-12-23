(function(root){
  'use strict';
  function orderKey(value){
    if(typeof value!=='string')return null;
    const key=value.normalize('NFC').replace(/[óÓ]/g,'6').trim().replace(/^#\s*/,'').trim();
    // Preserve case and all meaningful characters. Only accented ó/Ó is repaired; never equate O/0 or I/l.
    return /^[A-Za-z0-9][A-Za-z0-9_-]{4,79}$/.test(key)?key:null;
  }
  function analyze(jobs){
    const groups=new Map(),byId=new Map();
    for(const job of jobs){
      if(job.state!=='done')continue;
      const key=orderKey(job.result?.order_id);
      if(!key){byId.set(job.id,{status:'missing',key:null});continue;}
      if(!groups.has(key))groups.set(key,[]);
      groups.get(key).push(job);
    }
    let duplicates=0,repeatGroups=0;
    for(const [key,group] of groups){
      if(group.length>1){repeatGroups++;duplicates+=group.length-1;}
      group.forEach((job,i)=>byId.set(job.id,{status:i>0?'duplicate':group.length>1?'first':'unique',key,groupSize:group.length,firstId:group[0].id,firstName:group[0].file.name}));
    }
    return {byId,unique:groups.size,duplicates,repeatGroups,missing:[...byId.values()].filter(x=>x.status==='missing').length};
  }
  root.VoteDuplicates={orderKey,analyze};if(typeof module!=='undefined')module.exports=root.VoteDuplicates;
})(typeof globalThis!=='undefined'?globalThis:this);
