/* A small bag-of-words Naive Bayes router for the two supported intents.
 * The model selects tools, never writes or guesses order facts. */
const examples = {
  location: ['where is my order','track my delivery','show the rider location','has it been picked up','when will it arrive','current status of my food','where is the driver','what is the eta'],
  delay: ['why is my order late','what caused the delay','taking too long','why has it not arrived','why is delivery delayed','why is food still waiting','reason for the wait','what is holding up my order']
};
const words = s => s.toLowerCase().match(/[a-z]+/g)||[];
const vocabulary=new Set(Object.values(examples).flatMap(lines=>lines.flatMap(words)));
const trained=Object.fromEntries(Object.entries(examples).map(([label,lines])=>{
  const counts=new Map();let size=0;
  for(const line of lines)for(const word of words(line)){counts.set(word,(counts.get(word)||0)+1);size++;}
  return [label,{counts,size}];
}));
export function classifyIntent(question){
  const tokens=words(question).filter(w=>vocabulary.has(w));
  if(!tokens.length)return 'location';
  const scores=Object.entries(trained).map(([label,model])=>[label,tokens.reduce((sum,word)=>sum+Math.log(((model.counts.get(word)||0)+1)/(model.size+vocabulary.size)),0)]);
  return scores.sort((a,b)=>b[1]-a[1])[0][0];
}
export async function answerOrder(question,tools){
  const intent=classifyIntent(question);
  const facts=await tools.get_order(), track=await tools.get_tracking(), reason=await tools.classify_delay(track);
  const statements={PLACED:'Your order has been placed.',ACCEPTED:'The restaurant is preparing your order.',READY:track.rider_id?'Your meal is ready and a rider has been assigned.':'Your meal is ready; we are looking for a rider.',PICKED_UP:'Your rider has picked up your order.',DELIVERED:'Your order has been delivered.',CANCELLED:'Your order was cancelled.'};
  const explanation={PAYMENT_PENDING:'Payment is still pending.',RESTAURANT_ACCEPTANCE:'The restaurant has not accepted the order yet.',PREPARATION:'The restaurant is still preparing the meal.',AWAITING_RIDER:'No rider has accepted an offer yet.',RIDER_OFFLINE:'The assigned rider has not sent a recent location.',RIDER_EN_ROUTE_TO_PICKUP:'The rider is travelling to the restaurant.',IN_TRANSIT:'The order is in transit.',NONE:'There is no active delay reason.'};
  const eta=track.eta_minutes!==null?' Estimated arrival: '+track.eta_minutes+' minutes.':' A live ETA is not currently available.';
  const answer=(intent==='delay'?explanation[reason]+' '+statements[facts.status]:statements[facts.status]+' '+explanation[reason])+eta;
  return {answer,order_id:facts.id,status:facts.status,intent,delay_reason:reason,eta_minutes:track.eta_minutes,tool_calls:['get_order','get_tracking','classify_delay']};
}
