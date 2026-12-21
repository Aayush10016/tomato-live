import express from 'express';
import { randomUUID, createHmac, createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { db, tx, one, init } from './db.js';
import { auth, token, requireThat, assertOwner, ApiError } from './auth.js';
import { legal, tracking, delayReason } from './domain.js';
import { kickWorker } from './dispatch.js';
import { spec } from './openapi.js';

const app = express();
app.disable('x-powered-by');
app.use(express.json({limit:'256kb',verify:(req,res,buf)=>{req.rawBody=buf;}}));
const uuid = z.string().uuid();
const coords = z.object({lat:z.number().finite().min(-90).max(90),lng:z.number().finite().min(-180).max(180)});
const count = z.number().int().min(0).max(1000);
const query = (sql,args) => db().query(sql,args);
const getOrder = id => one(db(),'SELECT * FROM orders WHERE id=$1',[uuid.parse(id)]);
const output = o => { const {idem_key,request_hash,...rest}=o; return {...rest,total:Number(o.total)}; };
const getTrack = async o => tracking(o,o.rider_id?await one(db(),'SELECT * FROM locations WHERE rider_id=$1',[o.rider_id]):null);
app.get('/api/health',async(req,res)=>{await init();res.json({status:'ok',database:'connected'});});
app.get('/openapi.json',(req,res)=>res.json(spec));
app.get('/docs',(req,res)=>res.type('html').send('<!doctype html><html><head><title>Tomato Live API</title><link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5/swagger-ui.css"></head><body><div id="swagger-ui"></div><script src="https://unpkg.com/swagger-ui-dist@5/swagger-ui-bundle.js"></script><script>SwaggerUIBundle({url:"/openapi.json",dom_id:"#swagger-ui"})</script></body></html>'));
app.use('/api',async(req,res,next)=>{await init();next();});

app.post('/api/eval/actors',async(req,res)=>{
  requireThat(process.env.EVAL_ENABLED==='true',404,'NOT_FOUND','Not found');
  const input=z.object({riders:count,restaurants:count,customers:count,near:coords,rider_capacity:z.number().int().min(1).max(20).default(2)}).parse(req.body);
  const result=await tx(async c=>{
    const result={riders:[],restaurants:[],customers:[]};
    const actors=[],locations=[];
    for(const [plural,role] of [['riders','rider'],['restaurants','restaurant'],['customers','customer']]) {
      for(let i=0;i<input[plural];i++){
        const id=randomUUID(), capacity=role==='rider'?input.rider_capacity:0;
        const lat=input.near.lat,lng=input.near.lng;
        actors.push({id,role,capacity,lat,lng});
        if(role==='rider') locations.push({rider_id:id,lat,lng});
        result[plural].push({id,token:token({id,role}),...(role==='rider'?{capacity}:{})});
      }
    }
    await c.query(`INSERT INTO actors(id,role,capacity,lat,lng) SELECT id,role,capacity,lat,lng
       FROM jsonb_to_recordset($1::jsonb) AS x(id uuid,role text,capacity int,lat float8,lng float8)`,[JSON.stringify(actors)]);
    await c.query(`INSERT INTO locations(rider_id,lat,lng) SELECT rider_id,lat,lng
       FROM jsonb_to_recordset($1::jsonb) AS x(rider_id uuid,lat float8,lng float8)`,[JSON.stringify(locations)]);
    return result;
  });
  res.json(result);
});

app.post('/api/orders',auth('customer'),async(req,res)=>{
  const idempotency=z.string().trim().min(1).max(200).parse(req.get('Idempotency-Key'));
  const data=z.object({restaurant_id:uuid, total:z.number().positive().max(1e9).optional(),
    amount:z.number().positive().max(1e9).optional(), items:z.array(z.record(z.any())).max(100).default([]),
    pickup:coords.optional(), dropoff:coords.optional(), delivery:coords.optional(),
    pickup_location:coords.optional(), delivery_location:coords.optional(), dropoff_location:coords.optional(),
    restaurant_location:coords.optional(), customer_location:coords.optional(),
    pickup_lat:z.number().optional(),pickup_lng:z.number().optional(),dropoff_lat:z.number().optional(),dropoff_lng:z.number().optional()
  }).passthrough().parse(req.body);
  const restaurant=await one(db(),"SELECT * FROM actors WHERE id=$1 AND role='restaurant'",[data.restaurant_id]);
  requireThat(restaurant,404,'NOT_FOUND','Restaurant not found');
  const customer=await one(db(),"SELECT * FROM actors WHERE id=$1 AND role='customer'",[req.actor.sub]);
  requireThat(customer,401,'INVALID_TOKEN','Unknown customer');
  const fallbackPickup={lat:restaurant.lat,lng:restaurant.lng}, fallbackDrop={lat:customer.lat,lng:customer.lng};
  const pickup=coords.parse(data.pickup||data.pickup_location||data.restaurant_location||(data.pickup_lat!==undefined?{lat:data.pickup_lat,lng:data.pickup_lng}:fallbackPickup));
  const drop=coords.parse(data.dropoff||data.delivery||data.delivery_location||data.dropoff_location||data.customer_location||(data.dropoff_lat!==undefined?{lat:data.dropoff_lat,lng:data.dropoff_lng}:fallbackDrop));
  const total=z.number().positive().max(1e9).parse(data.total??data.amount??data.items.reduce((s,item)=>s+Number(item.price??item.unit_price??0)*Number(item.quantity??1),0));
  const rounded=Math.round(total*100)/100;
  const hash=createHash('sha256').update(JSON.stringify([data.restaurant_id,rounded,pickup,drop,data.items])).digest('hex');
  const result=await tx(async c=>{
    const created=await one(c,`INSERT INTO orders(id,customer_id,restaurant_id,total,pickup_lat,pickup_lng,drop_lat,drop_lng,items,idem_key,request_hash)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT(customer_id,idem_key) DO NOTHING RETURNING *`,
      [randomUUID(),req.actor.sub,data.restaurant_id,rounded,pickup.lat,pickup.lng,drop.lat,drop.lng,JSON.stringify(data.items),idempotency,hash]);
    if(created)return {created:true,order:created};
    const old=await one(c,'SELECT * FROM orders WHERE customer_id=$1 AND idem_key=$2',[req.actor.sub,idempotency]);
    requireThat(old.request_hash===hash,409,'IDEMPOTENCY_CONFLICT','Key already used with another payload');return {created:false,order:old};
  });
  res.status(result.created?201:200).json(output(result.order));
});

app.post('/api/payments/webhook',async(req,res)=>{
  const signature=req.get('X-Signature')||'', pieces=Object.fromEntries(signature.split(',').map(x=>x.trim().split('=')));
  const t=Number(pieces.t), received=pieces.v1;
  requireThat(Number.isInteger(t)&&Math.abs(Date.now()/1000-t)<=300&&/^[a-f0-9]{64}$/i.test(received||''),401,'BAD_SIGNATURE','Missing, invalid or stale signature');
  const secret=process.env.PAYMENT_WEBHOOK_SECRET;
  if(!secret)throw new Error('PAYMENT_WEBHOOK_SECRET is required');
  const expected=createHmac('sha256',secret).update(String(t)+'.').update(req.rawBody||Buffer.alloc(0)).digest();
  requireThat(timingSafeEqual(expected,Buffer.from(received,'hex')),401,'BAD_SIGNATURE','Invalid signature');
  const event=z.object({id:z.string().min(1).max(200),type:z.literal('payment.succeeded'),data:z.object({order_id:uuid,amount:z.number().positive()})}).parse(req.body);
  await tx(async c=>{
    const o=await one(c,'SELECT * FROM orders WHERE id=$1 FOR UPDATE',[event.data.order_id]);
    requireThat(o,404,'NOT_FOUND','Order not found');
    requireThat(Math.round(event.data.amount*100)===Math.round(Number(o.total)*100),422,'AMOUNT_MISMATCH','Payment amount differs from order total');
    const inserted=await one(c,'INSERT INTO payment_events(id,order_id) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING id',[event.id,o.id]);
    requireThat(inserted,409,'REPLAYED_EVENT','Payment event already processed');
    requireThat(o.status!=='CANCELLED',409,'ORDER_CANCELLED','Order cancelled');
    await c.query('UPDATE orders SET paid=true,updated_at=now() WHERE id=$1',[o.id]);
  });
  res.json({received:true});
});

app.post('/api/orders/:id/status',auth(),async(req,res)=>{
  const id=uuid.parse(req.params.id), {status}=z.object({status:z.enum(['PLACED','ACCEPTED','READY','PICKED_UP','DELIVERED','CANCELLED'])}).parse(req.body);
  const order=await tx(async c=>{
    // Lock the queue row first, matching worker lock order.
    await c.query('SELECT order_id FROM dispatch_jobs WHERE order_id=$1 FOR UPDATE',[id]);
    const o=await one(c,'SELECT * FROM orders WHERE id=$1 FOR UPDATE',[id]);assertOwner(req.actor,o);
    const admin=req.actor.role==='admin', role=req.actor.role;
    requireThat(admin||(role==='restaurant'&&['ACCEPTED','READY','CANCELLED'].includes(status))||(role==='rider'&&['PICKED_UP','DELIVERED'].includes(status))||(role==='customer'&&status==='CANCELLED'&&o.status==='PLACED'),403,'FORBIDDEN','Role cannot set this status');
    requireThat(legal(o.status,status),409,'INVALID_TRANSITION','Illegal order state transition');
    requireThat(status!=='ACCEPTED'||o.paid,409,'PAYMENT_REQUIRED','Payment must succeed before acceptance');
    requireThat(status!=='PICKED_UP'||o.rider_id,409,'NO_RIDER','Order must have an assigned rider');
    if(status==='CANCELLED'||status==='DELIVERED'){
      if(o.rider_id)await c.query('UPDATE actors SET active=active-1 WHERE id=$1',[o.rider_id]);
      const pending=await one(c,"UPDATE offers SET state='CANCELLED' WHERE order_id=$1 AND state='PENDING' RETURNING rider_id",[id]);
      if(pending)await c.query('UPDATE actors SET reserved=reserved-1 WHERE id=$1',[pending.rider_id]);
      await c.query('DELETE FROM dispatch_jobs WHERE order_id=$1',[id]);
    }
    const updated=await one(c,"UPDATE orders SET status=$2,updated_at=now(),ready_at=CASE WHEN $2='READY' THEN now() ELSE ready_at END WHERE id=$1 RETURNING *",[id,status]);
    if(status==='READY')await c.query('INSERT INTO dispatch_jobs(order_id) VALUES($1) ON CONFLICT DO NOTHING',[id]);
    return updated;
  });
  res.json(output(order));
  if(status==='READY'||status==='DELIVERED'||status==='CANCELLED')kickWorker();
});

app.post('/api/riders/:id/location',auth('rider','admin'),async(req,res)=>{
  const id=uuid.parse(req.params.id);requireThat(req.actor.role==='admin'||req.actor.sub===id,403,'FORBIDDEN','Not your rider');
  const loc=coords.parse(req.body.location||req.body);
  const result=await one(db(),`INSERT INTO locations(rider_id,lat,lng) SELECT id,$2,$3 FROM actors WHERE id=$1 AND role='rider'
    ON CONFLICT(rider_id) DO UPDATE SET lat=excluded.lat,lng=excluded.lng,seen_at=now() RETURNING *`,[id,loc.lat,loc.lng]);
  requireThat(result,404,'NOT_FOUND','Rider not found');
  res.json({id,lat:result.lat,lng:result.lng,online:true,seen_at:result.seen_at});kickWorker();
});
app.get('/api/riders/:id/offers',auth('rider','admin'),async(req,res)=>{
  const id=uuid.parse(req.params.id);requireThat(req.actor.role==='admin'||req.actor.sub===id,403,'FORBIDDEN','Not your rider');
  const {rows}=await query("SELECT id AS offer_id,order_id,expires_at FROM offers WHERE rider_id=$1 AND state='PENDING' AND expires_at>now() ORDER BY created_at",[id]);
  res.json({offers:rows});kickWorker();
});
app.post('/api/riders/:id/offers/:offerId/accept',auth('rider','admin'),async(req,res)=>{
  const id=uuid.parse(req.params.id),offerId=uuid.parse(req.params.offerId);requireThat(req.actor.role==='admin'||req.actor.sub===id,403,'FORBIDDEN','Not your rider');
  const order=await tx(async c=>{
    const lookup=await one(c,'SELECT order_id FROM offers WHERE id=$1 AND rider_id=$2',[offerId,id]);requireThat(lookup,404,'NOT_FOUND','Offer not found');
    await c.query('SELECT order_id FROM dispatch_jobs WHERE order_id=$1 FOR UPDATE',[lookup.order_id]);
    const o=await one(c,'SELECT * FROM orders WHERE id=$1 FOR UPDATE',[lookup.order_id]);
    const offer=await one(c,'SELECT *,expires_at>now() AS valid FROM offers WHERE id=$1',[offerId]);
    requireThat(offer.state==='PENDING'&&offer.valid,409,'OFFER_EXPIRED','Offer is no longer available');
    requireThat(o.status==='READY'&&!o.rider_id,409,'ORDER_ASSIGNED','Order already assigned or not ready');
    const rider=await one(c,'SELECT * FROM actors WHERE id=$1 FOR UPDATE',[id]);
    requireThat(rider.reserved>0&&rider.active<rider.capacity,409,'CAPACITY_EXCEEDED','Rider has no free slot');
    const loc=await one(c,"SELECT * FROM locations WHERE rider_id=$1 AND seen_at>now()-interval '60 seconds'",[id]);
    requireThat(loc,409,'RIDER_OFFLINE','Send a location ping before accepting');
    await c.query("UPDATE offers SET state='ACCEPTED' WHERE id=$1",[offerId]);
    await c.query('UPDATE actors SET reserved=reserved-1,active=active+1 WHERE id=$1',[id]);
    await c.query('DELETE FROM dispatch_jobs WHERE order_id=$1',[o.id]);
    return one(c,'UPDATE orders SET rider_id=$2,updated_at=now() WHERE id=$1 RETURNING *',[o.id,id]);
  });
  res.json(output(order));
});

app.get('/api/orders/:id',auth(),async(req,res)=>{
  const o=await getOrder(req.params.id);assertOwner(req.actor,o);res.json(output(o));
});
app.get('/api/orders/:id/track',auth(),async(req,res)=>{
  const first=await getOrder(req.params.id);assertOwner(req.actor,first);
  res.set({'Content-Type':'text/event-stream','Cache-Control':'no-cache, no-transform','Connection':'keep-alive','X-Accel-Buffering':'no'});
  res.flushHeaders();
  let closed=false;res.on('close',()=>{closed=true;});
  let previous='',lastBeat=Date.now(), end=Date.now()+51000;
  while(!closed&&Date.now()<end){
    const current=await getOrder(first.id), t=await getTrack(current), payload=JSON.stringify(t);
    if(payload!==previous){res.write('event: tracking\ndata: '+payload+'\n\n');previous=payload;}
    else if(Date.now()-lastBeat>10000){res.write(': keepalive\n\n');lastBeat=Date.now();}
    if(['DELIVERED','CANCELLED'].includes(current.status))break;
    await new Promise(r=>setTimeout(r,1000));
  }
  if(!closed)res.end();
});

app.post('/api/support/ask',auth('customer','admin'),async(req,res)=>{
  const data=z.object({order_id:uuid,question:z.string().trim().min(1).max(1000)}).parse(req.body);
  // Tool calls execute against the authorized order; response is rendered exclusively from their results.
  const order=await getOrder(data.order_id);assertOwner(req.actor,order);
  const tools={get_order:()=>output(order),get_tracking:()=>getTrack(order),classify_delay:t=>delayReason(order,t)};
  const facts=tools.get_order(),track=await tools.get_tracking(),reason=tools.classify_delay(track);
  const statements={PLACED:'Your order has been placed.',ACCEPTED:'The restaurant is preparing your order.',READY:track.rider_id?'Your meal is ready and a rider has been assigned.':'Your meal is ready; we are looking for a rider.',PICKED_UP:'Your rider has picked up your order.',DELIVERED:'Your order has been delivered.',CANCELLED:'Your order was cancelled.'};
  const explanation={PAYMENT_PENDING:'Payment is still pending.',RESTAURANT_ACCEPTANCE:'The restaurant has not accepted the order yet.',PREPARATION:'The restaurant is still preparing the meal.',AWAITING_RIDER:'No rider has accepted an offer yet.',RIDER_OFFLINE:'The assigned rider has not sent a recent location.',RIDER_EN_ROUTE_TO_PICKUP:'The rider is travelling to the restaurant.',IN_TRANSIT:'The order is in transit.',NONE:'There is no active delay reason.'};
  const answer=statements[facts.status]+' '+explanation[reason]+(track.eta_minutes!==null?' Estimated arrival: '+track.eta_minutes+' minutes.':' A live ETA is not currently available.');
  res.json({answer,order_id:order.id,status:facts.status,delay_reason:reason,eta_minutes:track.eta_minutes,tool_calls:['get_order','get_tracking','classify_delay']});
});

app.get('/api/ops/snapshot',async(req,res)=>{
  // Anonymous aggregate operational metrics only; no actor identities or locations.
  const metrics=await one(db(),`SELECT (SELECT count(*)::int FROM orders) AS orders,
   (SELECT count(*)::int FROM orders WHERE status='READY' AND rider_id IS NULL) AS waiting,
   (SELECT count(*)::int FROM locations WHERE seen_at>now()-interval '60 seconds') AS online,
   (SELECT count(*)::int FROM orders WHERE status='PICKED_UP') AS in_transit,
   (SELECT count(*)::int FROM offers WHERE state='PENDING' AND expires_at>now()) AS offers,
   (SELECT count(*)::int FROM orders WHERE status='DELIVERED') AS delivered`);
  res.json({metrics,as_of:new Date().toISOString()});
});
app.use('/api',(req,res)=>res.status(404).json({error:{code:'NOT_FOUND',message:'Route not found'}}));
app.use((error,req,res,next)=>{
  if(res.headersSent)return next(error);
  if(error instanceof z.ZodError)return res.status(400).json({error:{code:'VALIDATION_ERROR',message:'Invalid request',details:error.issues.map(i=>({field:i.path.join('.'),message:i.message}))}});
  if(error instanceof ApiError)return res.status(error.status).json({error:{code:error.code,message:error.message}});
  if(error.type==='entity.parse.failed')return res.status(400).json({error:{code:'INVALID_JSON',message:'Invalid JSON'}});
  console.error(error.message);
  res.status(500).json({error:{code:'INTERNAL_ERROR',message:'Unexpected server error'}});
});
export default app;
