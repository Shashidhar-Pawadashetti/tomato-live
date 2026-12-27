// Usage: WEBHOOK_SECRET=... node simulate.js http://localhost:3000 200 100
import {createHmac,randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import {setTimeout as sleep} from 'node:timers/promises'
const [base='http://localhost:3000',n='200',r='100']=process.argv.slice(2)
const count=Number(n),riders=Number(r),secret=process.env.WEBHOOK_SECRET
assert(secret,'Set WEBHOOK_SECRET for the test environment')
const near={lat:12.9716,lng:77.5946}
const start=Date.now()
const location=(i,phase=0)=>({lat:near.lat+Math.sin(i+phase)*0.008,lng:near.lng+Math.cos(i*3+phase)*0.008})
async function call(path,user,body,headers={}){
  const res=await fetch(base+'/api/'+path,{method:body===undefined?'GET':'POST',
    headers:{'Content-Type':'application/json',...(user?{Authorization:'Bearer '+user.token}:{}),...headers},
    body:JSON.stringify(body),signal:AbortSignal.timeout(30000)})
  const raw=await res.text()
  if(!res.ok) throw new Error(path+' '+res.status+' '+raw.slice(0,250))
  return JSON.parse(raw)
}
async function parallel(items,fn,width=12){
  let cursor=0
  await Promise.all(Array.from({length:Math.min(width,items.length)},async()=>{
    while(cursor<items.length){const i=cursor++;await fn(items[i],i)}
  }))
}
const people=await call('eval/actors',null,{riders,customers:count,restaurants:5,near,rider_capacity:2})
const tick=()=>parallel(people.riders,(u,i)=>call('riders/'+u.id+'/location',u,location(i,(Date.now()-start)/30000)))
await tick()
let moving=false
const timer=setInterval(async()=>{if(!moving){moving=true;try{await tick()}finally{moving=false}}},5000)
const ids=new Set(), assigned=new Set()
const change=(id,user,status)=>call('orders/'+id+'/status',user,{status})
try{
  await parallel(people.customers,async(c,i)=>{
    const shop=people.restaurants[i%5]
    const o=await call('orders',c,{restaurant_id:shop.id,total:150+i,delivery_location:location(i,1)},{'Idempotency-Key':randomUUID()})
    ids.add(o.id)
    const event={id:randomUUID(),type:'payment.succeeded',data:{order_id:o.id,amount:o.total}}
    const t=Math.floor(Date.now()/1000)
    const signature=createHmac('sha256',secret).update(t+'.'+JSON.stringify(event)).digest('hex')
    await call('payments/webhook',null,event,{'X-Signature':'t='+t+',v1='+signature})
    await change(o.id,shop,'ACCEPTED')
    await change(o.id,shop,'READY')
  })
  assert.equal(ids.size,count)
  console.log('Ready:',count,'Riders:',riders)
  let maxLoad=0
  while(assigned.size<count && Date.now()-start<120000){
    await parallel(people.riders,async rider=>{
      const prefix='riders/'+rider.id+'/offers'
      const {offers}=await call(prefix,rider)
      assert(offers.length<=rider.capacity,'Overbooked rider')
      const accepted=await Promise.all(offers.map(async offer=>{
        const order=await call(prefix+'/'+offer.offer_id+'/accept',rider,{})
        assert.equal(order.rider_id,rider.id)
        assert(ids.has(order.id)&&!assigned.has(order.id),'Duplicate or foreign order')
        assigned.add(order.id)
        return order
      }))
      maxLoad=Math.max(maxLoad,accepted.length)
      for(const o of accepted){
        await change(o.id,rider,'PICKED_UP')
        await change(o.id,rider,'DELIVERED')
      }
    })
    if(assigned.size<count) await sleep(600)
  }
  console.log({uniqueAssignments:assigned.size,maxLoad,seconds:(Date.now()-start)/1000})
  assert.equal(assigned.size,count,'Orders still waiting')
}finally{clearInterval(timer)}
