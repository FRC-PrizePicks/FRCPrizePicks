const fs=require('fs');
const env={};
for(const l of fs.readFileSync('/tmp/envprod','utf8').split('\n')){const i=l.indexOf('=');if(i>0)env[l.slice(0,i).trim().replace(/^"|"$/g,'')]=l.slice(i+1).trim().replace(/^"|"$/g,'');}
const {initializeApp,cert}=require('firebase-admin/app');
const {getDatabase}=require('firebase-admin/database');
initializeApp({credential:cert({projectId:env.FIREBASE_PROJECT_ID,clientEmail:env.FIREBASE_CLIENT_EMAIL,privateKey:env.FIREBASE_PRIVATE_KEY.replace(/\\n/g,'\n')}),databaseURL:env.FIREBASE_DATABASE_URL});
const db=getDatabase();
(async()=>{for(let i=0;i<20;i++){const v=await db.ref('locks/gamestate').get();console.log(new Date().toISOString().slice(11,23),JSON.stringify(v.val()));await new Promise(r=>setTimeout(r,250));}})().then(()=>process.exit(0)).catch(e=>{console.log('ERR',e.message);process.exit(1)});
