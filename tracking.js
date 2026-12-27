import {read,view} from './orders.js'
export async function track(db,user,id,signal){
  let initial=await read(db,user,id), previous='', stopped=false, sequence=0
  const encoder=new TextEncoder()
  const stream=new ReadableStream({
    async pull(controller){
      while(!stopped && !signal.aborted){
        const order=view(initial??await read(db,user,id))
        initial=null
        const next=JSON.stringify(order)
        if(next!==previous){
          previous=next
          controller.enqueue(encoder.encode('id: '+(++sequence)+'\ndata: '+next+'\n\n'))
          if(['DELIVERED','CANCELLED'].includes(order.status)) controller.close()
          return
        }
        await new Promise(resolve=>setTimeout(resolve,1000))
        if(++sequence%12===0 && !stopped){
          controller.enqueue(encoder.encode(': keepalive\n\n'))
          return
        }
      }
      if(!stopped) controller.close()
    },
    cancel(){stopped=true}
  })
  return new Response(stream,{headers:{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-cache, no-transform','X-Accel-Buffering':'no'}})
}
