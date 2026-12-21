import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {request,ok,pay,near,createOrder,status,sleep} from '../scripts/client.js';
const enabled=!!process.env.BASE_URL;
test('parallel idempotency, payment replay, transition and capacity races',{skip:!enabled,timeout:90000},async()=>{
  const {riders:[rider],restaurants:[restaurant],customers:[customer]}=await ok('/api/eval/actors','POST',{riders:1,restaurants:1,customers:1,near,rider_capacity:2});
  const key=randomUUID();
  const created=await Promise.all(Array.from({length:8},()=>createOrder(restaurant,customer,key)));
  assert.equal(new Set(created.map(o=>o.id)).size,1);
  const orders=[created[0],...await Promise.all([createOrder(restaurant,customer),createOrder(restaurant,customer)])];
  const prepay=await request('/api/orders/'+orders[0].id+'/status','POST',{status:'ACCEPTED'},restaurant.token);assert.equal(prepay.status,409);
  assert.equal((await pay(orders[0],randomUUID(),true)).status,401);
  const event=randomUUID();assert.equal((await pay(orders[0],event)).status,200);assert.equal((await pay(orders[0],event)).status,409);
  for(const o of orders.slice(1))assert.equal((await pay(o)).status,200);
  for(const o of orders){await status(o,restaurant,'ACCEPTED');}
  await Promise.all(orders.map(o=>status(o,restaurant,'READY')));
  let offers=[];
  for(let i=0;i<20;i++){offers=(await ok('/api/riders/'+rider.id+'/offers','GET',null,rider.token)).offers.filter(f=>orders.some(o=>o.id===f.order_id));if(offers.length===2)break;await sleep(1000);}
  assert.equal(offers.length,2);
  const calls=await Promise.all(offers.flatMap(f=>Array.from({length:4},()=>request('/api/riders/'+rider.id+'/offers/'+f.offer_id+'/accept','POST',{},rider.token))));
  assert.equal(calls.filter(c=>c.status===200).length,2);
  const read=await Promise.all(orders.map(o=>ok('/api/orders/'+o.id,'GET',null,customer.token)));
  assert.equal(read.filter(o=>o.rider_id===rider.id).length,2);
  for(const o of read.filter(o=>o.rider_id===rider.id)){await status(o,rider,'PICKED_UP');await status(o,rider,'DELIVERED');}
});
