import { randomUUID } from 'node:crypto';
import { waitUntil } from '@vercel/functions';
import { db, tx, one } from './db.js';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const radius = () => Number(process.env.DISPATCH_RADIUS_KM || 10);

// All operations touching an offer lock job -> order -> rider. The queue is durable.
// A reservation consumes a capacity slot before the offer becomes visible.
export async function dispatchOne() {
  return tx(async c => {
    const job = await one(c, 'SELECT * FROM dispatch_jobs WHERE run_at <= now() ORDER BY run_at,order_id LIMIT 1 FOR UPDATE SKIP LOCKED');
    if (!job) return false;
    const o = await one(c,'SELECT * FROM orders WHERE id=$1 FOR UPDATE',[job.order_id]);
    if (!o || o.status !== 'READY' || o.rider_id) {
      await c.query('DELETE FROM dispatch_jobs WHERE order_id=$1',[job.order_id]); return true;
    }
    const pending = await one(c,"SELECT * FROM offers WHERE order_id=$1 AND state='PENDING'",[o.id]);
    if (pending) {
      if (new Date(pending.expires_at).getTime() > Date.now()) {
        await c.query('UPDATE dispatch_jobs SET run_at=$2 WHERE order_id=$1',[o.id,pending.expires_at]); return true;
      }
      await c.query("UPDATE offers SET state='EXPIRED' WHERE id=$1",[pending.id]);
      await c.query('UPDATE actors SET reserved=reserved-1 WHERE id=$1',[pending.rider_id]);
    }
    const lat = o.pickup_lat, lng = o.pickup_lng, km = radius();
    const latRange = km / 110.5, lngRange = km / Math.max(1, 110.5*Math.cos(lat*Math.PI/180));
    const rider = await one(c,`
      SELECT a.id, 6371*acos(least(1,greatest(-1,sin(radians($1))*sin(radians(l.lat))+
         cos(radians($1))*cos(radians(l.lat))*cos(radians(l.lng-$2))))) AS distance
      FROM locations l JOIN actors a ON a.id=l.rider_id
      WHERE l.seen_at > now()-interval '60 seconds' AND a.active+a.reserved<a.capacity
        AND l.lat BETWEEN $1-$3 AND $1+$3 AND l.lng BETWEEN $2-$4 AND $2+$4
        AND 6371*acos(least(1,greatest(-1,sin(radians($1))*sin(radians(l.lat))+
             cos(radians($1))*cos(radians(l.lat))*cos(radians(l.lng-$2))))) <= $5
        AND NOT EXISTS(SELECT 1 FROM offers f WHERE f.order_id=$6 AND f.rider_id=a.id AND f.created_at>now()-interval '2 minutes')
      ORDER BY distance,a.id LIMIT 1 FOR UPDATE OF a SKIP LOCKED
    `, [lat,lng,latRange,lngRange,km,o.id]);
    if (!rider) {
      await c.query("UPDATE dispatch_jobs SET run_at=now()+interval '3 seconds' WHERE order_id=$1",[o.id]); return true;
    }
    await c.query('UPDATE actors SET reserved=reserved+1 WHERE id=$1',[rider.id]);
    const offer = await one(c,`INSERT INTO offers(id,order_id,rider_id,state,expires_at)
      VALUES($1,$2,$3,'PENDING',now()+interval '30 seconds') RETURNING expires_at`,[randomUUID(),o.id,rider.id]);
    await c.query('UPDATE dispatch_jobs SET run_at=$2 WHERE order_id=$1',[o.id,offer.expires_at]);
    return true;
  });
}

let running;
export function kickWorker() {
  if (running) return;
  // Vercel keeps background work alive after the response; standalone mode uses
  // the same queue loop. No offer is computed in the request handler.
  running = new Promise(resolve => setTimeout(resolve, 0)).then(async () => {
    const end=Date.now()+49000;
    while(Date.now()<end) {
      let worked = false;
      for(let i=0;i<32;i++) { if (!await dispatchOne()) break; worked=true; }
      const next = await one(db(),'SELECT min(run_at) AS next FROM dispatch_jobs');
      if (!next?.next) break;
      const delay = Math.max(100, Math.min(1000,new Date(next.next).getTime()-Date.now()));
      await sleep(worked ? 100 : delay);
    }
  }).catch(e=>console.error('dispatch worker',e.message)).finally(()=>{running=undefined;});
  if(process.env.VERCEL) waitUntil(running);
}
