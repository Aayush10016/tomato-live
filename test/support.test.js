import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyIntent,answerOrder} from '../src/support.js';
test('statistical intent router differentiates location and delay',()=>{
  assert.equal(classifyIntent('where is my order?'),'location');
  assert.equal(classifyIntent('why is my order late?'),'delay');
});
test('support output calls the tools and reflects only the returned facts',async()=>{
  let calls=[];
  const response=await answerOrder('why is my order late?',{get_order:()=>{calls.push('order');return {id:'a',status:'READY'}},get_tracking:()=>{calls.push('tracking');return {rider_id:null,eta_minutes:null}},classify_delay:()=>{calls.push('reason');return 'AWAITING_RIDER'}});
  assert.deepEqual(calls,['order','tracking','reason']);assert.equal(response.status,'READY');assert.equal(response.delay_reason,'AWAITING_RIDER');assert.match(response.answer,/No rider has accepted/);assert.equal(response.eta_minutes,null);
});
