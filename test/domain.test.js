import test from 'node:test';
import assert from 'node:assert/strict';
import {legal,distance,tracking,delayReason} from '../src/domain.js';

test('only the specified lifecycle transitions are legal',()=>{
  const route=['PLACED','ACCEPTED','READY','PICKED_UP','DELIVERED'];
  for(let i=0;i<route.length;i++)for(let j=0;j<route.length;j++)assert.equal(legal(route[i],route[j]),j===i+1);
  assert.equal(legal('READY','CANCELLED'),true);assert.equal(legal('PICKED_UP','CANCELLED'),false);
});
test('distance is symmetrical and tracking ETA decreases as rider approaches',()=>{
  const a={lat:26.9,lng:75.8},b={lat:26.92,lng:75.8};
  assert.ok(distance(a,b)>2&&distance(a,b)<3);assert.equal(distance(a,b),distance(b,a));
  const now=Date.now(),order={id:'test',status:'PICKED_UP',rider_id:'r',drop_lat:b.lat,drop_lng:b.lng};
  assert.ok(tracking(order,{...a,seen_at:new Date(now)},now).eta_minutes>tracking(order,{...b,seen_at:new Date(now)},now).eta_minutes);
  assert.equal(tracking(order,{...a,seen_at:new Date(now-60001)},now).eta_minutes,null);
  assert.equal(delayReason(order,tracking(order,{...a,seen_at:new Date(now-60001)},now)),'RIDER_OFFLINE');
});
