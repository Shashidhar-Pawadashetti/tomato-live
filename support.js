import {check,one,string} from './core.js'
import {read,view} from './orders.js'

// A small multinomial Naive Bayes classifier selects tools. Training is local
// and deterministic. Statuses, times and causes never come from this model.
const examples={
  locate:['where is my order','where is it','track delivery please','show live rider location',
    'when will food arrive','order status now','what is the eta','how far is the driver','where is my rider'],
  delay:['why is it late','why is the delivery delayed','what is causing the delay','why is my order late',
    'taking too long','why am i still waiting','why has my rider stopped','no driver yet','food is overdue']
}
const words=s=>s.toLowerCase().match(/[a-z]+/g)||[]
const vocab=new Set(Object.values(examples).flatMap(rows=>words(rows.join(' '))))
const model=Object.entries(examples).map(([intent,rows])=>{
  const tokens=words(rows.join(' ')), count=new Map()
  for(const word of tokens) count.set(word,(count.get(word)??0)+1)
  return {intent,count,n:tokens.length}
})
function classify(text){
  const tokens=words(text).filter(t=>vocab.has(t))
  return model.map(m=>({intent:m.intent,score:tokens.reduce((sum,t)=>
    sum+Math.log(((m.count.get(t)??0)+1)/(m.n+vocab.size)),0)})).sort((a,b)=>b.score-a.score)[0].intent
}

export function delayReason(row){
  const age=Date.now()-row.updated
  if(['CANCELLED','DELIVERED'].includes(row.status)) return ['CLOSED','The order is closed.']
  if(!row.payment) return ['PAYMENT_PENDING','Payment confirmation is pending.']
  if(row.status==='PLACED') return ['AWAITING_RESTAURANT','The restaurant has not accepted yet.']
  if(row.status==='ACCEPTED') return ['PREPARATION','The restaurant has not marked the food ready.']
  if(!row.rider) return row.offered&&row.due>Date.now()
    ? ['OFFER_PENDING','Waiting for a rider to accept an offer.']
    : ['DISPATCH_PENDING','A rider has not been assigned yet.']
  if(Date.now()-row.seen>=60000) return ['STALE_LOCATION','The last rider ping is at least a minute old.']
  if(row.status==='READY'&&age>300000) return ['PICKUP_PENDING','Pickup has not been confirmed.']
  return ['UNKNOWN','No specific delay has been confirmed.']
}

export async function support(db,user,b){
  check(['admin','customer'].includes(user.role),403,'Customer or admin required')
  const question=string(b.question??b.message??b.query,1000)
  const intent=classify(question), calls=[]
  const tools={
    async get_order(){
      const id=b.order_id??b.orderId??(user.role==='customer'?
        (await one(db,'SELECT id FROM orders WHERE customer=? ORDER BY created DESC,rowid DESC LIMIT 1',user.sub))?.id:null)
      check(id,404,'Provide a valid order_id')
      return read(db,user,string(id))
    },
    get_tracking:view,
    classify_delay:delayReason
  }
  async function invoke(name,arg){ calls.push(name); return tools[name](arg) }
  const row=await invoke('get_order'), o=await invoke('get_tracking',row)
  const [reason,detail]=await invoke('classify_delay',row)
  let answer='Order '+o.id+' is '+o.status+'.'
  if(o.rider_location) answer+=o.rider_location.online?
    ' Rider at '+o.rider_location.lat.toFixed(5)+', '+o.rider_location.lng.toFixed(5)+'.':' Rider location is stale.'
  if(o.eta_seconds && o.paid && o.rider_location?.online!==false) answer+=' Estimated arrival in '+o.eta_minutes+' min.'
  if(intent==='delay'||!o.paid||!o.rider_id) answer+=' '+detail
  return {answer,intent,order_id:o.id,status:o.status,eta_seconds:o.eta_seconds,delay_reason:reason,tool_calls:calls}
}
