import {createHmac,randomUUID} from 'node:crypto';
export const base=process.env.BASE_URL||'http://localhost:3000';
export const sleep=ms=>new Promise(r=>setTimeout(r,ms));
export async function request(path,method='GET',data,token,headers={}){
  const res=await fetch(base+path,{method,headers:{...(data?{'Content-Type':'application/json'}:{}),...(token?{'Authorization':'Bearer '+token}:{}),...headers},...(data?{body:JSON.stringify(data)}:{})});
  let json;try{json=await res.json();}catch{json={};}return {status:res.status,json};
}
export async function ok(...args){const x=await request(...args);if(x.status>=400)throw Error(JSON.stringify(x));return x.json;}
export async function pay(order,id=randomUUID(),bad=false){
  const body=JSON.stringify({id,type:'payment.succeeded',data:{order_id:order.id,amount:order.total}});
  const t=Math.floor(Date.now()/1000),v1=createHmac('sha256',bad?'wrong':process.env.PAYMENT_WEBHOOK_SECRET||'whsec_aiopen_r2_test').update(t+'.'+body).digest('hex');
  return fetch(base+'/api/payments/webhook',{method:'POST',headers:{'Content-Type':'application/json','X-Signature':'t='+t+',v1='+v1},body});
}
export const near={lat:Number(process.env.SIM_LAT||26.9124),lng:Number(process.env.SIM_LNG||75.7873)};
export async function createOrder(restaurant,customer,key=randomUUID()){
  return ok('/api/orders','POST',{restaurant_id:restaurant.id,total:250,pickup:near,dropoff:{lat:near.lat+.01,lng:near.lng+.003}},customer.token,{'Idempotency-Key':key});
}
export async function status(order,actor,state){return ok('/api/orders/'+order.id+'/status','POST',{status:state},actor.token);}
