// A self-contained test checkout. The server signs only the event for a
// brand-new synthetic order in its own isolated group, never arbitrary input.
import {actors} from './auth.js'
import {create} from './orders.js'
import {uuid,one} from './core.js'
export async function fixture(env){
  const near={lat:12.9716,lng:77.5946}
  const {riders,customers,restaurants}=await actors(env,{near,riders:2,restaurants:1,customers:1,rider_capacity:1})
  const c=customers[0],shop=restaurants[0]
  const {zone}=await one(env.DB,'SELECT zone FROM actors WHERE id=?',c.id)
  const [order]=await create(env.DB,{role:'customer',sub:c.id,zone},
    {restaurant_id:shop.id,total:250,delivery_location:{lat:12.9916,lng:77.5946}},uuid())
  const t=Math.floor(Date.now()/1000)
  const event={id:uuid(),type:'payment.succeeded',data:{order_id:order.id,amount:250}}
  const encode=s=>new TextEncoder().encode(s)
  const key=await crypto.subtle.importKey('raw',encode(env.WEBHOOK_SECRET),{name:'HMAC',hash:'SHA-256'},false,['sign'])
  const digest=await crypto.subtle.sign('HMAC',key,encode(t+'.'+JSON.stringify(event)))
  const hex=Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,'0')).join('')
  return {c,shop,riders,event,signature:'t='+t+',v1='+hex}
}

export function demo(){
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Tomato Live · Test delivery</title>
  <style>body{font:17px/1.55 system-ui;color:#19332e;background:#fffcf7;margin:6vh auto;padding:0 5%;max-width:800px}
  h1{font-size:clamp(36px,6vw,52px);letter-spacing:-.05em;margin-bottom:12px;line-height:1.1}a{color:#146451}
  button{font:inherit;font-weight:600;background:#b3311e;border:0;border-radius:8px;padding:12px 20px;color:white;cursor:pointer}
  button:disabled{background:#536761;cursor:wait}li{padding:9px 0;border-bottom:1px solid #d9e1db;overflow-wrap:anywhere}li::marker{color:#146451}ol{padding-left:28px}p{max-width:660px}</style></head>
  <body><a href="/docs">Tomato Live · API reference</a><h1>Follow a test delivery</h1>
  <p>Create a ₹250 mock order and watch the API verify payment, select the closer rider and stream the trip. Each run uses fresh test accounts. No money changes hands.</p>
  <button id="start">Run delivery</button><ol id="out" aria-live="polite"></ol>
  <script>
  const button=document.querySelector('#start')
  const log=s=>{const li=document.createElement('li');li.textContent=s;document.querySelector('#out').append(li)}
  const pause=ms=>new Promise(r=>setTimeout(r,ms))
  button.onclick=async()=>{
    button.disabled=true
    document.querySelector('#out').replaceChildren()
    const abort=new AbortController()
    const timeout=setTimeout(()=>abort.abort(),60000)
    try{
      async function api(path,actor,body,headers={},expected=200){
        const response=await fetch('/api/'+path,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',...(actor?{Authorization:'Bearer '+actor.token}:{}),...headers},body:JSON.stringify(body),signal:abort.signal})
        if(response.status!==expected) throw Error(path+' returned '+response.status+' '+(await response.text()).slice(0,160))
        return response.json()
      }
      const {c,shop,riders:[r,b],event,signature}=await api('eval/demo',null,{})
      const id=event.data.order_id, path='orders/'+id, prefix='riders/'+r.id
      const change=(actor,status)=>api(path+'/status',actor,{status})
      const ping=(actor,lat)=>api('riders/'+actor.id+'/location',actor,{lat,lng:77.5946})
      log('Order '+id+' placed')
      await api('payments/webhook',null,event,{'X-Signature':signature})
      await api('payments/webhook',null,event,{'X-Signature':signature},409)
      log('Payment verified. Replay rejected with HTTP 409.')
      await change(shop,'ACCEPTED')
      await Promise.all([ping(b,12.99),ping(r,12.972)])
      await change(shop,'READY')
      log('Restaurant marked the order ready. Waiting for dispatch.')
      let offer
      for(let i=0;i<15 && !offer;i++){
        await pause(500)
        offer=(await api(prefix+'/offers',r)).offers[0]
      }
      if(!offer) throw Error('No offer reached the closest rider.')
      const accept=prefix+'/offers/'+offer.offer_id+'/accept'
      await api(accept,r,{})
      await api(accept,r,{}, {},409)
      log('Nearest rider assigned. Second acceptance rejected.')
      await change(r,'PICKED_UP')
      const stream=await fetch('/api/'+path+'/track',{headers:{Authorization:'Bearer '+c.token},signal:abort.signal})
      if(!stream.ok)throw Error('Tracking returned '+stream.status)
      const reader=stream.body.pipeThrough(new TextDecoderStream()).getReader()
      let buffer=''
      async function snapshot(){
        for(;;){
          const end=buffer.indexOf('\\n\\n')
          if(end<0){
            const chunk=await reader.read()
            if(chunk.done)throw Error('Tracking disconnected')
            buffer+=chunk.value
            continue
          }
          const frame=buffer.slice(0,end);buffer=buffer.slice(end+2)
          const data=frame.split('\\n').find(s=>s.startsWith('data: '))
          if(data)return JSON.parse(data.slice(6))
        }
      }
      const first=await snapshot()
      log('Live pickup · ETA '+first.eta_seconds+' seconds')
      await ping(r,12.988)
      const next=await snapshot()
      if(next.eta_seconds>=first.eta_seconds)throw Error('ETA did not decrease')
      log('Rider moved · ETA '+next.eta_seconds+' seconds')
      log((await api('support/ask',c,{order_id:id,question:'Where is my order?'})).answer)
      await change(r,'DELIVERED')
      const end=await snapshot()
      if(end.status!=='DELIVERED')throw Error('Missing delivery update')
      log('Delivered · All checks passed')
    }catch(e){log('Test stopped. '+e.message)}
    finally{clearTimeout(timeout);abort.abort();button.disabled=false}
  }
  </script></body></html>`,{headers:{'Content-Type':'text/html; charset=utf-8'}})
}
