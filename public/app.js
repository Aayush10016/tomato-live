const $=id=>document.getElementById(id);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function api(path,method='GET',data,token,headers={}){
  const res=await fetch(path,{method,headers:{...(data?{'Content-Type':'application/json'}:{}),...(token?{Authorization:'Bearer '+token}:{}),...headers},...(data?{body:JSON.stringify(data)}:{})});
  const result=await res.json();if(!res.ok)throw Error(result.error?.message||'Request failed');return result;
}
async function refresh(){
  try{
    const {metrics,as_of}=await api('/api/ops/snapshot');
    for(const key of ['orders','waiting','online','in_transit','offers','delivered'])$(key).textContent=metrics[key];
    $('waitflow').textContent=metrics.waiting;$('transitflow').textContent=metrics.in_transit;
    const max=Math.max(1,metrics.waiting,metrics.offers,metrics.in_transit,metrics.delivered);
    for(const [id,key] of [['waitbar','waiting'],['offerbar','offers'],['transitbar','in_transit'],['deliveredbar','delivered']])$(id).style.width=metrics[key]/max*100+'%';
    $('connection').innerHTML='<i></i> Service online';$('connection').classList.remove('offline');$('updated').textContent=new Date(as_of).toLocaleTimeString();
  }catch{$('connection').innerHTML='<i></i> Service unavailable';$('connection').classList.add('offline');}
}
refresh();setInterval(refresh,5000);
let controller;
async function track(){
  controller?.abort();controller=new AbortController();
  const signal=controller.signal, id=$('oid').value.trim(),token=$('jwt').value.trim();
  $('supportform').hidden=false;
  while(!signal.aborted){
    try{
      const response=await fetch('/api/orders/'+encodeURIComponent(id)+'/track',{headers:{Authorization:'Bearer '+token},signal});
      if(!response.ok)throw Error('Unable to open tracking stream. Check order ID and token.');
      let buffer='';const reader=response.body.getReader(),decoder=new TextDecoder();
      while(!signal.aborted){const {value,done}=await reader.read();if(done)break;buffer+=decoder.decode(value,{stream:true});let index;while((index=buffer.indexOf('\n\n'))>=0){const frame=buffer.slice(0,index);buffer=buffer.slice(index+2);const line=frame.split('\n').find(x=>x.startsWith('data: '));if(!line)continue;const x=JSON.parse(line.slice(6));const box=$('trackresult');box.replaceChildren();const heading=document.createElement('span');heading.textContent=x.status.replaceAll('_',' ');const p=document.createElement('p');p.textContent='ETA: '+(x.eta_minutes==null?'not available':x.eta_minutes+' min')+' · Rider: '+(x.rider_id?x.rider_id.slice(0,8):'unassigned')+(x.location?' · Location: '+x.location.lat.toFixed(5)+', '+x.location.lng.toFixed(5)+(x.location.online?'':' (offline)'):'');box.append(heading,p);if(['DELIVERED','CANCELLED'].includes(x.status))return;}}
      await sleep(1000);
    }catch(e){if(!signal.aborted)$('trackresult').textContent=e.message;return;}
  }
}
$('trackform').addEventListener('submit',e=>{e.preventDefault();track();});
$('supportform').addEventListener('submit',async e=>{e.preventDefault();try{const x=await api('/api/support/ask','POST',{order_id:$('oid').value,question:$('question').value},$('jwt').value);$('answer').textContent=x.answer+' ['+x.delay_reason+']';}catch(e){$('answer').textContent=e.message;}});
const done=n=>{const li=$('steps').children[n];li.classList.add('done');li.firstElementChild.textContent='✓';};
$('demo').onclick=async()=>{
  $('demo').disabled=true;$('demo-result').textContent='Starting test delivery…';
  [...$('steps').children].forEach((li,i)=>{li.classList.remove('done');li.firstElementChild.textContent='0'+(i+1);});
  try{
    const near={lat:26.9124,lng:75.7873},actors=await api('/api/eval/actors','POST',{riders:2,restaurants:1,customers:1,near,rider_capacity:2});
    const [rider]=actors.riders,[restaurant]=actors.restaurants,[customer]=actors.customers;
    done(0);const order=await api('/api/orders','POST',{restaurant_id:restaurant.id,total:240,pickup:near,dropoff:{lat:26.921,lng:75.792}},customer.token,{'Idempotency-Key':crypto.randomUUID()});
    const body=JSON.stringify({id:crypto.randomUUID(),type:'payment.succeeded',data:{order_id:order.id,amount:order.total}});
    // This is the public evaluation fixture, not a production payment credential.
    const timestamp=Math.floor(Date.now()/1000),key=await crypto.subtle.importKey('raw',new TextEncoder().encode('whsec_aiopen_r2_test'),{name:'HMAC',hash:'SHA-256'},false,['sign']);
    const sig=[...new Uint8Array(await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(timestamp+'.'+body)))].map(x=>x.toString(16).padStart(2,'0')).join('');
    const payment=await fetch('/api/payments/webhook',{method:'POST',headers:{'Content-Type':'application/json','X-Signature':'t='+timestamp+',v1='+sig},body});
    if(!payment.ok)throw Error('Test payment rejected');done(1);
    for(const status of ['ACCEPTED','READY'])await api('/api/orders/'+order.id+'/status','POST',{status},restaurant.token);
    done(2);let assigned;
    for(let i=0;i<30&&!assigned;i++){for(const r of actors.riders){const {offers}=await api('/api/riders/'+r.id+'/offers','GET',null,r.token);const offer=offers.find(x=>x.order_id===order.id);if(offer){await api('/api/riders/'+r.id+'/offers/'+offer.offer_id+'/accept','POST',{},r.token);assigned=r;break;}}if(!assigned)await sleep(1000);}
    if(!assigned)throw Error('No offer received; check worker and active capacity');
    done(3);$('oid').value=order.id;$('jwt').value=customer.token;track();
    await api('/api/orders/'+order.id+'/status','POST',{status:'PICKED_UP'},assigned.token);done(4);$('demo-result').textContent='Delivery in progress. Watch the live rider updates below.';refresh();
    for(let i=1;i<=4;i++){await sleep(5000);await api('/api/riders/'+assigned.id+'/location','POST',{lat:near.lat+(26.921-near.lat)*i/4,lng:near.lng+(75.792-near.lng)*i/4},assigned.token);}
    await api('/api/orders/'+order.id+'/status','POST',{status:'DELIVERED'},assigned.token);$('demo-result').textContent='Delivered successfully. Capacity released.';refresh();
  }catch(e){$('demo-result').textContent=e.message;}finally{$('demo').disabled=false;}
};
