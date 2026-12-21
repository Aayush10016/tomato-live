const ref = name => ({$ref:'#/components/schemas/'+name});
const response = schema => ({description:'Successful response',content:{'application/json':{schema}}});
const body = schema => ({required:true,content:{'application/json':{schema}}});
const idParam = name => ({name,in:'path',required:true,schema:{type:'string',format:'uuid'}});
const auth = [{bearerAuth:[]}];
const object = (properties,required=Object.keys(properties)) => ({type:'object',properties,required});
const id = {type:'string',format:'uuid'};
const status={type:'string',enum:['PLACED','ACCEPTED','READY','PICKED_UP','DELIVERED','CANCELLED']};
const fault={description:'API error',content:{'application/json':{schema:ref('Error')}}};
const operation=(summary,security,requestBody,parameters=[],schema={type:'object'})=>({summary,security,...(requestBody?{requestBody}:{}),parameters,responses:{200:response(schema),400:fault,401:fault,403:fault,404:fault,409:fault}});
export const spec={
  openapi:'3.0.3',info:{title:'Tomato Live',version:'1.0.0',description:'Order dispatch, payment and real-time tracking API.'},
  servers:[{url:'/'}],
  paths:{
    '/api/eval/actors':{post:operation('Create isolated test actors (only when enabled)',[],body(object({riders:{type:'integer',minimum:0,maximum:1000},restaurants:{type:'integer'},customers:{type:'integer'},near:ref('Coordinates'),rider_capacity:{type:'integer',default:2}})))},
    '/api/orders':{post:{...operation('Create an idempotent order',auth,body(object({restaurant_id:id,total:{type:'number'},pickup:ref('Coordinates'),dropoff:ref('Coordinates'),items:{type:'array',items:{type:'object'}}},['restaurant_id','total'])),[{name:'Idempotency-Key',in:'header',required:true,schema:{type:'string'}}],ref('Order')),responses:{201:response(ref('Order')),200:response(ref('Order')),400:fault,401:fault,409:fault}}},
    '/api/orders/{id}':{get:operation('Get authorized order',auth,null,[idParam('id')],ref('Order'))},
    '/api/orders/{id}/status':{post:operation('Apply legal role-authorized transition',auth,body(object({status})),[idParam('id')],ref('Order'))},
    '/api/riders/{id}/location':{post:operation('Update rider location',auth,body(ref('Coordinates')),[idParam('id')])},
    '/api/riders/{id}/offers':{get:operation('List unexpired offers',auth,null,[idParam('id')],object({offers:{type:'array',items:object({offer_id:id,order_id:id,expires_at:{type:'string',format:'date-time'}})}}))},
    '/api/riders/{id}/offers/{offerId}/accept':{post:operation('Atomically accept an order offer',auth,null,[idParam('id'),idParam('offerId')],ref('Order'))},
    '/api/orders/{id}/track':{get:{summary:'Subscribe to live tracking; reconnect when stream closes',security:auth,parameters:[idParam('id')],responses:{200:{description:'SSE tracking events',content:{'text/event-stream':{schema:{type:'string'}}}},401:fault,404:fault}}},
    '/api/payments/webhook':{post:operation('Verify raw signed payment webhook',[],body(object({id:{type:'string'},type:{type:'string',enum:['payment.succeeded']},data:object({order_id:id,amount:{type:'number'}})})),[{name:'X-Signature',in:'header',required:true,schema:{type:'string'}}])},
    '/api/support/ask':{post:operation('Order-grounded support and delay classification',auth,body(object({order_id:id,question:{type:'string'}})))},
    '/api/ops/snapshot':{get:operation('Anonymous aggregate operational counts',[],null)},
    '/api/health':{get:operation('Readiness check',[],null)}
  },
  components:{securitySchemes:{bearerAuth:{type:'http',scheme:'bearer',bearerFormat:'JWT'}},schemas:{
    Coordinates:object({lat:{type:'number',minimum:-90,maximum:90},lng:{type:'number',minimum:-180,maximum:180}}),
    Order:object({id,status,total:{type:'number'},paid:{type:'boolean'},customer_id:id,restaurant_id:id,rider_id:{...id,nullable:true}}),
    Error:object({error:object({code:{type:'string'},message:{type:'string'}})})
  }}
};
