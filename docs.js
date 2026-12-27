const id={type:'string',format:'uuid'}
const text={type:'string'}
const number={type:'number'}
const integer={type:'integer',minimum:0}
const object=(properties,required=Object.keys(properties))=>({type:'object',properties,required})
const array=items=>({type:'array',items})
const point=object({lat:{...number,minimum:-90,maximum:90},lng:{...number,minimum:-180,maximum:180}})
const actor=object({id,token:text})
const status={type:'string',enum:['PLACED','ACCEPTED','READY','PICKED_UP','DELIVERED','CANCELLED']}
const order=object({id,status,total:number,paid:{type:'boolean'},rider_id:{...id,nullable:true},customer_id:id,restaurant_id:id,
  delivery_location:point,rider_location:{...point,nullable:true},eta_seconds:integer,eta_minutes:integer})
const near={lat:12.9716,lng:77.5946}
const err=object({error:object({code:text,message:text})})
const media=(schema,example)=>({'application/json':{schema,example}})
const paths={}
function add(method,path,summary,input,example,output,header,anonymous=false){
  const parameters=[...path.matchAll(/\{(\w+)\}/g)].map(m=>({name:m[1],in:'path',required:true,schema:id}))
  if(header) parameters.push({name:header,in:'header',required:true,schema:text})
  const stream=path.endsWith('/track')
  const success={description:stream?'SSE snapshots of the complete order':'Successful request',content:stream?
    {'text/event-stream':{schema:text}}:media(output)}
  paths['/api/'+path]={[method]:{summary,parameters,security:anonymous?[]:[{bearer:[]}],
    ...(input?{requestBody:{required:true,content:media(input,example)}}:{}),
    responses:{200:success,...(path==='orders'?{201:success}:{}),default:{description:'Request failed',content:media(err)}}}}
}
add('post','eval/actors','Create isolated test actors',object({riders:integer,restaurants:integer,customers:integer,near:point,rider_capacity:integer}),
  {riders:2,restaurants:1,customers:1,near,rider_capacity:2},object({riders:array(object({id,token:text,capacity:integer})),customers:array(actor),restaurants:array(actor)}),null,true)
add('post','orders','Place an order',object({restaurant_id:id,total:number,items:array(object({name:text,quantity:integer,price:number})),delivery_location:point},['restaurant_id']),
  {restaurant_id:'RESTAURANT_ID',total:250,delivery_location:{lat:12.98,lng:77.61}},order,'Idempotency-Key')
add('post','payments/webhook','Confirm payment with a signed event',object({id:text,type:{type:'string',enum:['payment.succeeded']},data:object({order_id:id,amount:number})}),
  {id:'evt_01',type:'payment.succeeded',data:{order_id:'ORDER_ID',amount:250}},object({received:{type:'boolean'},paid:{type:'boolean'},order_id:id}),'X-Signature',true)
add('post','orders/{id}/status','Advance or cancel an order',object({status}),{status:'ACCEPTED'},order)
add('post','riders/{id}/location','Update GPS coordinates',point,near,object({id,lat:number,lng:number,updated_at:integer}))
add('get','riders/{id}/offers','Find active offers',null,null,object({offers:array(object({offer_id:id,order_id:id,expires_at:integer}))}))
add('post','riders/{id}/offers/{offerId}/accept','Accept a 30-second offer',null,null,order)
add('get','orders/{id}','Read order details',null,null,order)
add('get','orders/{id}/track','Stream status, rider and ETA',null,null,order)
add('post','support/ask','Ask about an order',object({order_id:id,question:text}),{order_id:'ORDER_ID',question:'Why is it late?'},
  object({answer:text,status,delay_reason:text,tool_calls:array(text)}))
export const spec={openapi:'3.0.3',info:{title:'Tomato Live',version:'1.0.0',description:'Use a bearer token from eval/actors. Send a total or priced items. Use the same monetary units for payment.'},
  components:{securitySchemes:{bearer:{type:'http',scheme:'bearer',bearerFormat:'JWT'}}},paths}
export function docs(){
  const list=Object.entries(paths).map(([path,operations])=>{
    const [verb,op]=Object.entries(operations)[0]
    const example=op.requestBody?.content['application/json'].example
    return `<details><summary><b class="${verb}">${verb.toUpperCase()}</b><code>${path}</code><span>${op.summary}</span></summary>
      <section>${op.security.length?'Authorization: Bearer &lt;token&gt;':'Public endpoint'}${op.parameters.filter(p=>p.in==='header').map(p=>'<br>Required header: '+p.name).join('')}
      ${example?'<pre>'+JSON.stringify(example,null,2)+'</pre>':''}
      <small>Response schema</small><pre>${JSON.stringify(op.responses[200].content,null,2)}</pre></section></details>`
  }).join('')
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Tomato Live · API reference</title><style>
  *{box-sizing:border-box}body{font:16px/1.55 system-ui;margin:auto;padding:0 5% 4rem;max-width:1130px;color:#192c2c;background:#fffcf7}
  nav,summary{display:flex;align-items:center;gap:1rem}nav{height:86px;border-bottom:1px solid #d8dfda}nav strong{font-size:1.3rem;letter-spacing:-1px}nav svg{width:38px}
  nav a:first-of-type{margin-left:auto}a{color:#146451;text-underline-offset:4px}h1{font-size:clamp(2.2rem,5vw,3.6rem);letter-spacing:-.055em;margin:32px 0 0;line-height:1.15}
  p{max-width:730px;color:#455955;margin:14px 0 28px}summary{padding:16px 4px;cursor:pointer}summary:after{content:'+';font-size:20px}details[open] summary:after{content:'−'}
  details{border-top:1px solid #d8dfda}details:last-child{border-bottom:1px solid #d8dfda}summary span{margin-left:auto;color:#4f625e;font-size:15px}
  b{font:700 14px monospace;color:#ac331e;background:#ffe6dc;text-align:center;padding:5px;border-radius:5px;min-width:56px}.get{color:#06634c;background:#d8f3e7}
  code{overflow-wrap:anywhere;font-size:15px;font-weight:600}section{padding:10px 24px}pre{overflow:auto;font-size:14px;max-height:340px;padding:20px;background:#182d2b;color:#ebfbf4;border-radius:8px}
  @media(max-width:800px){summary span{display:none}summary:after{margin-left:auto}nav{font-size:14px;gap:10px}nav strong{font-size:18px}section{padding:8px}code{font-size:14px}}
  </style></head><body><nav><svg viewBox="0 0 40 40" aria-hidden="true"><path fill="#ec4833" d="M6 12C-4 24 9 38 20 38S43 24 34 12C28 5 12 5 6 12Z"/><path fill="#12634e" d="M18 9L9 6l5 6-4 5 10-4 9 4-4-6 6-5-9 3 2-8h-5z"/></svg><strong>Tomato Live</strong><a href="/health">Health</a><a href="/openapi.json">OpenAPI JSON</a></nav>
  <h1>Dispatch &amp; tracking API</h1><p>Start with the evaluation actors. Use the customer token to place an order, confirm payment with a signed webhook, then use the restaurant token to mark it accepted and ready. Expand a route for its request and response. <a href="/demo">Run a test delivery</a>.</p>
  ${list}</body></html>`,{headers:{'Content-Type':'text/html; charset=utf-8'}})
}
