import {check,point,one,limit,json,string,nowSQL as clock} from './core.js'
import {authenticate,actors,verifyPayment} from './auth.js'
import {create,read,view,payment,transition} from './orders.js'
import {accept,offers,wake,dispatch} from './dispatch.js'
import {track} from './tracking.js'
import {support} from './support.js'
import {demo,fixture} from './demo.js'
import {docs,spec} from './docs.js'

async function route(req,env,ctx){
  const path=new URL(req.url).pathname.replace(/\/$/,'')||'/'
  const db=env.DB, post=req.method==='POST', get=req.method==='GET'
  if(get && (path==='/'||path==='/docs')) return docs()
  if(get && path==='/demo' && env.ENABLE_EVAL==='true') return demo()
  if(get && path==='/openapi.json') return json(spec)
  if(get && path==='/health') return json({service:'tomato-live',...await one(db,"SELECT 'ok' AS status FROM (SELECT 1) LEFT JOIN actors ON 0 LIMIT 1")})
  check(post||get,405,'Method not allowed')
  const webhook=path==='/api/payments/webhook'
  let b={}
  if(post){
    check(Number(req.headers.get('Content-Length'))<=65536,413,'Request too large')
    const bytes=new Uint8Array(await req.arrayBuffer())
    check(bytes.length<=65536,413,'Request too large')
    if(webhook) await verifyPayment(req.headers.get('X-Signature'),bytes,env.WEBHOOK_SECRET)
    try { b=bytes.length?JSON.parse(new TextDecoder().decode(bytes)):{} } catch{check(false,400,'Malformed JSON')}
    check(b && typeof b==='object' && !Array.isArray(b))
  }
  if(post && webhook) return json(await payment(db,b))
  if(post && ['/api/eval/demo','/api/eval/actors'].includes(path)){
    check(env.ENABLE_EVAL==='true',404,'Route disabled')
    await limit(db,'eval:'+ (req.headers.get('cf-connecting-ip')||'local'),60)
    if(path==='/api/eval/demo') return json(await fixture(env))
    return json(await actors(env,b))
  }
  const user=await authenticate(req,env.JWT_SECRET)
  if(post && path==='/api/orders'){
    const [o,status]=await create(db,user,b,req.headers.get('Idempotency-Key'))
    return json(view(o),status)
  }
  if(post && path==='/api/support/ask'){
    await limit(db,'support:'+user.sub,60)
    return json(await support(db,user,b))
  }
  const order=/^\/api\/orders\/([^/]+)(?:\/(status|track))?$/.exec(path)
  if(order){
    const [,id,action]=order
    if(get && action==='track') {
      check(['customer','admin'].includes(user.role),403,'Customer or admin required')
      return track(db,user,id,req.signal)
    }
    if(get && !action) {
      const row=await read(db,user,id)
      if(row.status==='READY'&&!row.rider) wake(ctx,db,row.zone)
      return json(view(row))
    }
    if(post && action==='status'){
      const status=string(b.status??b.new_status).toUpperCase()
      const row=await transition(db,user,id,status)
      if(['READY','DELIVERED','CANCELLED'].includes(status)) wake(ctx,db,row.zone)
      return json(view(await read(db,user,id)))
    }
  }
  const rider=/^\/api\/riders\/([^/]+)\/(location|offers)(?:\/([^/]+)\/accept)?$/.exec(path)
  if(rider){
    const [,id,action,offer]=rider
    check(user.role==='rider' && user.sub===id,403,'Wrong rider')
    if(action==='location' && post && !offer){
      const loc=point(b)
      const ping=await one(db,`UPDATE actors SET lat=?,lng=?,seen=${clock} WHERE id=? RETURNING seen`,loc.lat,loc.lng,id)
      check(ping,404,'Unknown rider')
      wake(ctx,db,user.zone)
      return json({id,...loc,online:true,updated_at:ping.seen})
    }
    if(action==='offers'){
      wake(ctx,db,user.zone)
      if(get && !offer) return json(await offers(db,id))
      if(post && offer){
        const row=await accept(db,id,offer)
        return json(view(await read(db,user,row.id)))
      }
    }
  }
  check(false,404,'Unknown endpoint')
}
export default {
  async scheduled(event,env,ctx){
    const zones=await env.DB.prepare(`SELECT DISTINCT zone FROM orders WHERE status='READY' AND rider IS NULL AND due<=${clock} LIMIT 10`).all()
    for(const row of zones.results) await dispatch(env.DB,row.zone)
  },
  async fetch(req,env,ctx){
    try {return await route(req,env,ctx)}
    catch(e){
      const status=e.status||500
      if(status===500) console.error(e.message)
      const code=({400:'INVALID_INPUT',401:'UNAUTHORIZED',403:'FORBIDDEN',404:'NOT_FOUND',405:'METHOD_NOT_ALLOWED',409:'CONFLICT',413:'TOO_LARGE',429:'RATE_LIMITED',503:'UNAVAILABLE'})[status]||'INTERNAL'
      return json({error:{code,message:status===500?'Internal server error':e.message}},status)
    }
  }
}
