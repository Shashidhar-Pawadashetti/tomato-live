import test from 'node:test'
import assert from 'node:assert/strict'
import {createHmac} from 'node:crypto'
import api from './index.js'
import {database} from './local.js'
import {dispatch} from './dispatch.js'
import {token} from './auth.js'

const near={lat:12.97,lng:77.59}
async function setup(capacity=1,riders=2){
  const DB=database(), env={DB,ENABLE_EVAL:'true',WEBHOOK_SECRET:'test-only-payment-key',JWT_SECRET:'testing-only-jwt-signing-key'}
  const pending=[]
  const ctx={waitUntil(p){pending.push(p)}}
  async function request(path,actor,body,headers={},status=200,stream=false){
    const req=new Request('http://localhost/api/'+path,{method:body===undefined?'GET':'POST',
      headers:{...headers,...(actor?{Authorization:'Bearer '+actor.token}:{})},body:JSON.stringify(body)})
    const r=await api.fetch(req,env,ctx)
    if(stream && r.ok) return r.body.getReader()
    const obj=await r.json()
    assert.equal(r.status,status,JSON.stringify(obj))
    if(status>=400) assert.ok(obj.error.code)
    return obj
  }
  const people=await request('eval/actors',null,{near,riders,restaurants:1,customers:2,rider_capacity:capacity})
  const [c,other]=people.customers,[shop]=people.restaurants,[a,b]=people.riders
  const order={restaurant_id:shop.id,items:[{price:125,quantity:2}],delivery_location:{lat:12.99,lng:77.59}}
  const place=(key=crypto.randomUUID(),status=201,payload=order)=>request('orders',c,payload,{'Idempotency-Key':key},status)
  const update=(id,status,user=shop,code=200)=>request('orders/'+id+'/status',user,{status},{},code)
  const pay=(id,event=crypto.randomUUID(),status=200,amount=250,t=Math.floor(Date.now()/1000))=>{
    const body={id:event,type:'payment.succeeded',data:{order_id:id,amount}}
    const digest=createHmac('sha256',env.WEBHOOK_SECRET).update(t+'.'+JSON.stringify(body)).digest('hex')
    return request('payments/webhook',null,body,{'X-Signature':'t='+t+',v1='+digest},status)
  }
  const ready=async()=>{
    const {id}=await place()
    await pay(id);await update(id,'ACCEPTED');await update(id,'READY')
    return id
  }
  const flush=()=>Promise.all(pending.splice(0))
  const list=async r=>(await request('riders/'+r.id+'/offers',r)).offers
  const take=(r,x,code=200)=>request('riders/'+r.id+'/offers/'+x.offer_id+'/accept',r,{}, {},code)
  const ping=(r,lat)=>request('riders/'+r.id+'/location',r,{lat,lng:near.lng})
  const zone=DB.sqlite.prepare('SELECT zone FROM actors LIMIT 1').get().zone
  return {DB,env,zone,c,shop,other,a,b,request,order,place,update,pay,ready,flush,list,take,ping}
}

test('identity, idempotency, role checks, signature and payment ordering',async()=>{
  const {place,order,c,other,request,update,pay,env,zone}=await setup()
  const x=await place('x')
  assert.equal(x.total,250)
  assert.equal((await place('x',200,{...order})).id,x.id)
  await place('x',409,{...order,items:[{price:1}]})
  await request('orders/'+x.id,other,undefined,{},403)
  await request('orders/'+x.id,null,undefined,{},401)
  await request('orders/'+x.id,{token:await token(env.JWT_SECRET,'operator','admin',zone)})
  await update(x.id,'ACCEPTED',c,403);await update(x.id,'ACCEPTED',undefined,409)
  await request('payments/webhook',null,{}, {'X-Signature':'t='+Math.floor(Date.now()/1000)+',v1='+'0'.repeat(64)},401)
  await pay(x.id,'evt',401,250,1000000000)
  await pay(x.id,'evt',409,249);await pay(x.id,'evt');await pay(x.id,'evt',409)
  await pay((await place()).id,'evt',409)
  await update(x.id,'READY',undefined,409);await update(x.id,'ACCEPTED');await update(x.id,'CANCELLED',c)
  await update(x.id,'READY',undefined,409)
})
test('concurrent dispatch, bounded capacity, single winner, capacity released',async()=>{
  const {ready,DB,zone,flush,list,take,a,update}=await setup(2,1)
  await Promise.all(Array.from({length:12},()=>ready()))
  await Promise.all(Array.from({length:8},()=>dispatch(DB,zone)))
  await flush()
  const offers=await list(a)
  assert.equal(offers.length,2)
  await Promise.all([take(a,offers[0]),take(a,offers[0],409),take(a,offers[1])])
  assert.equal((await list(a)).length,0)
  await update(offers[0].order_id,'PICKED_UP',a)
  await update(offers[0].order_id,'DELIVERED',a)
  DB.sqlite.exec('UPDATE orders SET due=0 WHERE rider IS NULL')
  await flush();assert.equal((await list(a)).length,1)
})
test('nearest rider, timeout, reassignment, offline filtering',async()=>{
  const {ready,ping,a,b,flush,list,take,DB,zone}=await setup()
  await ping(b,12.98);await ready();await flush()
  const [offer]=await list(a)
  assert.ok(offer)
  DB.sqlite.exec("UPDATE orders SET due=1")
  await take(a,offer,409)
  await dispatch(DB,zone)
  assert.equal((await list(b))[0].order_id,offer.order_id)
  DB.sqlite.prepare("UPDATE actors SET seen=? WHERE id=?").run(Date.now()-61000,a.id)
  await ready();await flush();assert.equal((await list(a)).length,0)
})
test('live SSE, ETA, grounded answers and order isolation',async()=>{
  const {ready,ping,a,c,other,flush,list,take,request,update}=await setup(1,1)
  const id=await ready();await flush()
  const query={order_id:id,question:'Why is it late?'}
  await request('support/ask',other,query,{},403)
  const answer=await request('support/ask',c,query)
  assert.equal(answer.intent,'delay');assert.equal(answer.status,'READY');assert.equal(answer.delay_reason,'OFFER_PENDING')
  await take(a,(await list(a))[0]);await update(id,'PICKED_UP',a)
  const reader=await request('orders/'+id+'/track',c,undefined,{},200,true)
  const event=async()=>JSON.parse(new TextDecoder().decode((await reader.read()).value).split('data: ')[1])
  const first=await event()
  await ping(a,12.989)
  const next=await event()
  assert.ok(next.eta_seconds<first.eta_seconds)
  await update(id,'DELIVERED',a)
  assert.equal((await event()).status,'DELIVERED')
  assert.equal((await reader.read()).done,true)
  await flush()
})
