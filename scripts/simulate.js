import {ok,request,pay,createOrder,status,near,sleep} from './client.js';
const count=Number(process.argv[2]||200),riderCount=Number(process.argv[3]||100);
const {riders,restaurants:[restaurant],customers:[customer]}=await ok('/api/eval/actors','POST',{riders:riderCount,restaurants:1,customers:1,near,rider_capacity:2});
let stop=false;
const move=async()=>{while(!stop){await Promise.all(riders.map((r,i)=>ok('/api/riders/'+r.id+'/location','POST',{lat:near.lat+Math.sin(i+Date.now()/1e5)*.01,lng:near.lng+Math.cos(i+Date.now()/1e5)*.01},r.token)));await sleep(5000);}};
const movement=move().catch(console.error);
const orders=[],assigned=new Set(),started=Date.now();
try{
  for(let i=0;i<count;i+=20){
    await Promise.all(Array.from({length:Math.min(20,count-i)},async()=>{const o=await createOrder(restaurant,customer);if(!(await pay(o)).ok)throw Error('Payment failed');await status(o,restaurant,'ACCEPTED');await status(o,restaurant,'READY');orders.push(o);}));
  }
  const ids=new Set(orders.map(o=>o.id));
  while(assigned.size<count&&Date.now()-started<120000){
    await Promise.all(riders.map(async r=>{
      const {offers}=await ok('/api/riders/'+r.id+'/offers','GET',null,r.token);
      for(const f of offers.filter(f=>ids.has(f.order_id))){
        const accepted=await request('/api/riders/'+r.id+'/offers/'+f.offer_id+'/accept','POST',{},r.token);
        if(accepted.status===200){if(assigned.has(f.order_id))throw Error('DOUBLE ASSIGNMENT');assigned.add(f.order_id);await status({id:f.order_id},r,'PICKED_UP');await status({id:f.order_id},r,'DELIVERED');}
      }
    }));
    await sleep(1000);
  }
  console.log(JSON.stringify({orders:count,riders:riderCount,delivered:assigned.size,elapsed_seconds:Math.round((Date.now()-started)/1000)},null,2));
  if(assigned.size!==count)process.exitCode=1;
}finally{stop=true;await movement;}
