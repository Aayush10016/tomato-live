const $ = id => document.getElementById(id);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const LABELS = { PLACED:'Placed', ACCEPTED:'Preparing', READY:'Ready for pickup', PICKED_UP:'On the road', DELIVERED:'Delivered', CANCELLED:'Cancelled' };

async function api(path, method = 'GET', data, token, headers = {}) {
  const res = await fetch(path, {
    method, headers: { ...(data ? {'Content-Type':'application/json'} : {}), ...(token ? {Authorization:'Bearer '+token} : {}), ...headers },
    ...(data ? {body:JSON.stringify(data)} : {})
  });
  const result = await res.json();
  if (!res.ok) throw Error(result.error?.message || 'Request failed');
  return result;
}

async function refresh() {
  try {
    const { metrics, as_of } = await api('/api/ops/snapshot');
    for (const key of ['orders','waiting','online','in_transit','offers','delivered']) $(key).textContent = metrics[key];
    $('waitflow').textContent = metrics.waiting;
    $('transitflow').textContent = metrics.in_transit;
    const max = Math.max(1,metrics.waiting,metrics.offers,metrics.in_transit,metrics.delivered);
    for (const [id,key] of [['waitbar','waiting'],['offerbar','offers'],['transitbar','in_transit'],['deliveredbar','delivered']]) {
      $(id).style.width = metrics[key]/max*100+'%';
    }
    $('connection').innerHTML = '<i></i> Service online';
    $('connection').classList.remove('offline');
    $('updated').textContent = new Date(as_of).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',second:'2-digit'});
  } catch {
    $('connection').innerHTML = '<i></i> Service unavailable';
    $('connection').classList.add('offline');
  }
}
refresh();
setInterval(refresh,5000);

let map, pickupMarker, dropMarker, riderMarker, routeLine, trailLine, orderData, trail = [];
const point = (lat,lng) => Number.isFinite(lat) && Number.isFinite(lng) ? [lat,lng] : null;
function initMap() {
  if (!window.L) {
    $('mapfallback').hidden = false;
    $('recenter').disabled = true;
    return;
  }
  map = L.map('map', {zoomControl:false, scrollWheelZoom:false}).setView([26.918,75.792],14);
  L.control.zoom({position:'topleft'}).addTo(map);
  const tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom:19, attribution:'&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
  }).addTo(map);
  let loaded = false;
  tiles.on('tileload', () => { loaded = true; $('mapfallback').hidden = true; });
  tiles.on('tileerror', () => { if (!loaded) $('mapfallback').hidden = false; });
  new ResizeObserver(() => map.invalidateSize({pan:false})).observe($('map'));
}
function removeLayers() {
  if (!map) return;
  for (const layer of [pickupMarker, dropMarker, riderMarker, routeLine, trailLine]) if (layer) layer.remove();
  pickupMarker = dropMarker = riderMarker = routeLine = trailLine = undefined;
  trail = [];
}
function fitRoute() {
  if (!map) return;
  const points = [pickupMarker,dropMarker,riderMarker].filter(Boolean).map(x => x.getLatLng());
  if (points.length > 1) map.fitBounds(L.latLngBounds(points).pad(.3), {maxZoom:16,animate:false});
  else if (points.length === 1) map.setView(points[0],15);
}
function drawOrder(order) {
  removeLayers();
  if (!map) return;
  const start = point(order.pickup_lat, order.pickup_lng), end = point(order.drop_lat, order.drop_lng);
  const marker = (coords,fill,label) => L.circleMarker(coords,{radius:8,color:'#fffef5',weight:3,fillColor:fill,fillOpacity:1}).bindTooltip(label).addTo(map);
  if (start) pickupMarker = marker(start,'#243b2d','Pickup');
  if (end) dropMarker = marker(end,'#d7ae55','Destination');
  if (start && end) routeLine = L.polyline([start,end],{color:'#647a5f',weight:2,dashArray:'5 7',opacity:.8}).addTo(map);
  fitRoute();
}
function drawRider(location) {
  if (!map || !location) return;
  const coords = point(location.lat,location.lng);
  if (!coords) return;
  if (!riderMarker) {
    riderMarker = L.circleMarker(coords, {radius:10,color:'#fffaf0',weight:3,fillColor:'#b93324',fillOpacity:1}).bindTooltip('Rider').addTo(map);
    fitRoute();
  } else riderMarker.setLatLng(coords);
  riderMarker.setStyle({fillColor:location.online?'#b93324':'#777d72'});
  const last = trail[trail.length-1];
  if (!last || last[0] !== coords[0] || last[1] !== coords[1]) trail.push(coords);
  if (trail.length>1) {
    if (!trailLine) trailLine = L.polyline(trail,{color:'#b93324',weight:4,opacity:.9}).addTo(map);
    else trailLine.setLatLngs(trail);
  }
}
initMap();
$('recenter').addEventListener('click',fitRoute);

let controller;
function setStream(label,active) {
  $('stream-state').classList.toggle('streaming',active);
  $('stream-state').replaceChildren();
  const i=document.createElement('i');
  $('stream-state').append(i,document.createTextNode(' '+label));
}
function enableSupport(enabled) {
  $('question').disabled = !enabled;
  $('ask').disabled = !enabled;
  document.querySelectorAll('[data-question]').forEach(button => button.disabled = !enabled);
  $('support-status').textContent = enabled ? 'ORDER CONNECTED' : 'NO ORDER';
}
function renderTracking(x) {
  $('trackstatus').textContent = LABELS[x.status] || x.status;
  $('tracketa').textContent = x.eta_minutes == null ? '—' : x.eta_minutes+' min';
  $('trackcoords').textContent = x.location ? x.location.lat.toFixed(5)+', '+x.location.lng.toFixed(5) : '—';
  $('rider-ref').textContent = x.rider_id ? 'Rider '+x.rider_id.slice(0,8)+(x.location&&!x.location.online?' · offline':'') : 'Not assigned';
  $('map-caption').textContent = 'Order '+x.order_id.slice(0,8).toUpperCase()+' · '+(LABELS[x.status]||x.status);
  drawRider(x.location);
  if (['DELIVERED','CANCELLED'].includes(x.status)) {
    setStream('COMPLETE',false);
    return true;
  }
  setStream('LIVE',true);
  return false;
}
async function track() {
  controller?.abort();
  controller = new AbortController();
  const signal = controller.signal, id = $('oid').value.trim(), token = $('jwt').value.trim();
  $('track-error').textContent = '';
  $('trackstatus').textContent = 'Connecting';
  $('tracketa').textContent = '—';
  $('trackcoords').textContent = '—';
  $('rider-ref').textContent = 'Not assigned';
  $('answer').textContent = 'Choose a question or enter your own.';
  enableSupport(false);
  setStream('CONNECTING',false);
  try {
    orderData = await api('/api/orders/'+encodeURIComponent(id),'GET',null,token);
    if (signal.aborted) return;
    drawOrder(orderData);
    enableSupport(true);
    while (!signal.aborted) {
      const response = await fetch('/api/orders/'+encodeURIComponent(id)+'/track',{headers:{Authorization:'Bearer '+token},signal});
      if (!response.ok) throw Error('Unable to open tracking stream. Check order ID and token.');
      let buffer = '';
      const reader = response.body.getReader(), decoder = new TextDecoder();
      while (!signal.aborted) {
        const {value,done} = await reader.read();
        if (done) break;
        buffer += decoder.decode(value,{stream:true});
        let index;
        while ((index=buffer.indexOf('\n\n')) >= 0) {
          const frame = buffer.slice(0,index);
          buffer = buffer.slice(index+2);
          const line = frame.split('\n').find(x => x.startsWith('data: '));
          if (!line) continue;
          if (renderTracking(JSON.parse(line.slice(6)))) { await reader.cancel(); return; }
        }
      }
      if (!signal.aborted) { setStream('RECONNECTING',false); await sleep(1000); }
    }
  } catch (e) {
    if (!signal.aborted) {
      $('track-error').textContent = e.message;
      $('trackstatus').textContent = 'Not connected';
      setStream('NOT CONNECTED',false);
      enableSupport(false);
    }
  }
}
$('trackform').addEventListener('submit',event => { event.preventDefault(); track(); });
async function askSupport(question) {
  $('answer').textContent = 'Checking the order…';
  $('ask').disabled = true;
  try {
    const result = await api('/api/support/ask','POST',{order_id:$('oid').value,question},$('jwt').value);
    $('answer').textContent = result.answer+' ['+result.delay_reason+']';
  } catch (e) { $('answer').textContent = e.message; }
  finally { $('ask').disabled = false; }
}
$('supportform').addEventListener('submit',event => { event.preventDefault(); askSupport($('question').value.trim()); });
document.querySelectorAll('[data-question]').forEach(button => button.addEventListener('click',() => {
  $('question').value = button.dataset.question;
  askSupport(button.dataset.question);
}));
document.querySelectorAll('.nav-link[href^="#"]').forEach(link => link.addEventListener('click', () => {
  document.querySelectorAll('.nav-link').forEach(x => x.classList.remove('active'));
  link.classList.add('active');
}));

const done = n => {
  const li = $('steps').children[n];
  li.classList.add('done');
  li.firstElementChild.textContent = '✓';
  $('run-counter').textContent = (n+1)+' / 5';
};
$('demo').onclick = async () => {
  $('demo').disabled = true;
  $('demo-result').textContent = 'Starting test delivery…';
  $('run-counter').textContent = '0 / 5';
  [...$('steps').children].forEach((li,i) => { li.classList.remove('done'); li.firstElementChild.textContent = '0'+(i+1); });
  try {
    // A distinct pickup point gives concurrent demo sessions their own nearest riders.
    const near = {lat:26.9124+(Math.random()-.5)*.018,lng:75.7873+(Math.random()-.5)*.018};
    const dropoff = {lat:near.lat+.0086,lng:near.lng+.0047};
    const actors = await api('/api/eval/actors','POST',{riders:2,restaurants:1,customers:1,near,rider_capacity:2});
    const [restaurant] = actors.restaurants, [customer] = actors.customers;
    done(0);
    const order = await api('/api/orders','POST',{restaurant_id:restaurant.id,total:240,pickup:near,dropoff},customer.token,{'Idempotency-Key':crypto.randomUUID()});
    await api('/api/eval/orders/'+order.id+'/pay','POST',{},customer.token);
    done(1);
    for (const status of ['ACCEPTED','READY']) await api('/api/orders/'+order.id+'/status','POST',{status},restaurant.token);
    done(2);
    let assigned;
    for (let i=0; i<30 && !assigned; i++) {
      for (const rider of actors.riders) {
        const {offers} = await api('/api/riders/'+rider.id+'/offers','GET',null,rider.token);
        const offer = offers.find(x => x.order_id===order.id);
        if (!offer) continue;
        await api('/api/riders/'+rider.id+'/offers/'+offer.offer_id+'/accept','POST',{},rider.token);
        assigned = rider;
        break;
      }
      if (!assigned) await sleep(1000);
    }
    if (!assigned) throw Error('No offer received; check worker and available capacity');
    done(3);
    $('oid').value = order.id; $('jwt').value = customer.token;
    track();
    await api('/api/orders/'+order.id+'/status','POST',{status:'PICKED_UP'},assigned.token);
    done(4);
    $('demo-result').textContent = 'Delivery in progress. Rider position updates every five seconds.';
    refresh();
    for (let i=1; i<=4; i++) {
      await sleep(5000);
      await api('/api/riders/'+assigned.id+'/location','POST',{lat:near.lat+(dropoff.lat-near.lat)*i/4,lng:near.lng+(dropoff.lng-near.lng)*i/4},assigned.token);
    }
    await api('/api/orders/'+order.id+'/status','POST',{status:'DELIVERED'},assigned.token);
    $('demo-result').textContent = 'Delivered. Rider capacity released.';
    refresh();
  } catch (e) { $('demo-result').textContent = e.message; }
  finally { $('demo').disabled = false; }
};
