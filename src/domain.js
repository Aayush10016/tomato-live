export const transitions = {
  PLACED: ['ACCEPTED','CANCELLED'], ACCEPTED: ['READY','CANCELLED'],
  READY: ['PICKED_UP','CANCELLED'], PICKED_UP: ['DELIVERED'], DELIVERED: [], CANCELLED: []
};
export const legal = (from, to) => transitions[from]?.includes(to) || false;
export function distance(a,b) {
  const r = Math.PI / 180, dLat=(b.lat-a.lat)*r, dLng=(b.lng-a.lng)*r;
  const h=Math.sin(dLat/2)**2+Math.cos(a.lat*r)*Math.cos(b.lat*r)*Math.sin(dLng/2)**2;
  return 6371*2*Math.atan2(Math.sqrt(Math.min(1,h)),Math.sqrt(Math.max(0,1-h)));
}
export function tracking(order, loc, now = Date.now()) {
  const online = !!loc && now - new Date(loc.seen_at).getTime() < 60000;
  const terminal = ['DELIVERED','CANCELLED'].includes(order.status);
  let eta = null;
  if (order.status === 'DELIVERED') eta = 0;
  else if (online && !terminal) {
    const pickup={lat:order.pickup_lat,lng:order.pickup_lng}, drop={lat:order.drop_lat,lng:order.drop_lng};
    const km = order.status === 'PICKED_UP' ? distance(loc,drop) : distance(loc,pickup)+distance(pickup,drop);
    eta = Math.ceil(km * 1.25 / 22 * 60 + (order.status === 'PICKED_UP' ? 0 : 2));
  }
  return { order_id:order.id,status:order.status,rider_id:order.rider_id,
    location:loc?{lat:loc.lat,lng:loc.lng,seen_at:loc.seen_at,online}:null,eta_minutes:eta };
}
export function delayReason(order, track, now = Date.now()) {
  if (!order.paid && order.status === 'PLACED') return 'PAYMENT_PENDING';
  if (order.status === 'PLACED') return 'RESTAURANT_ACCEPTANCE';
  if (order.status === 'ACCEPTED') return 'PREPARATION';
  if (order.status === 'READY' && !order.rider_id) return 'AWAITING_RIDER';
  if (order.rider_id && !track.location?.online && !['DELIVERED','CANCELLED'].includes(order.status)) return 'RIDER_OFFLINE';
  if (order.status === 'READY') return 'RIDER_EN_ROUTE_TO_PICKUP';
  if (order.status === 'PICKED_UP') return 'IN_TRANSIT';
  return 'NONE';
}
