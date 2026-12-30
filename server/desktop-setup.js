import {ModelSetup,optimize} from './setup.js';
import {WhatsApp} from './whatsapp.js';
import {importer} from './import-hermes.js';
import {HttpError} from './store.js';
import {requestIsLocal} from './phone-access.js';

export function desktopSetup(app,context){
  const {localModels,store,protect,approve,reply}=context;
  const setup=new ModelSetup(localModels);
  const migration=importer(context);
  const whatsapp=new WhatsApp({dir:store.dataDir,protect,approve,reply});
  const prefix='/api/agent/setup';
  app.use(prefix,(req,res,next)=>{
    if(!requestIsLocal(req))throw new HttpError(403,'Open Jarvis on the host computer.');
    next();
  });
  app.get(prefix+'/models',async(req,res)=>res.json(await setup.overview()));
  app.get(prefix+'/status',async(req,res)=>res.json(await setup.status()));
  app.post(prefix+'/download',async(req,res)=>res.status(202).json(await setup.download(req.body?.id)));
  app.post(prefix+'/cancel',(req,res)=>{setup.jobs.get(req.body?.id)?.controller.abort();res.json({ok:true})});
  app.post(prefix+'/optimize',async(req,res)=>res.json(await optimize(localModels,req.body?.id)));
  app.post(prefix+'/start',async(req,res)=>res.status(202).json(await setup.start(req.body?.id)));
  app.post(prefix+'/stop',(req,res)=>{setup.stop();res.json({ok:true})});
  app.post(prefix+'/preview',(req,res)=>res.json(migration.preview(req.body?.files)));
  app.post(prefix+'/import',async(req,res)=>res.json(await migration.apply(req.body?.id,req.body?.indices)));
  app.get(prefix+'/whatsapp',(req,res)=>res.json(whatsapp.status()));
  app.post(prefix+'/whatsapp/:action',async(req,res)=>{
    const {id,on,text}=req.body||{};
    switch(req.params.action){
      case 'connect': await whatsapp.start();break;
      case 'disconnect':await whatsapp.disconnect();break;
      case 'groups':await whatsapp.refresh();break;
      case 'select':whatsapp.select(id,on);break;
      case 'draft':return res.json(await whatsapp.draft(id));
      case 'send':await whatsapp.send(id,text);break;
      default:throw new HttpError(404,'Unknown WhatsApp action.');
    }
    res.json(whatsapp.status());
  });
  app.locals.closeSetup=()=>{setup.close();return whatsapp.disconnect(false)};
}
