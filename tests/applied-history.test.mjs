import test from 'node:test';import assert from 'node:assert/strict';
import {buildAppliedRows,companyKey,appliedHistory} from '../scripts/applied-history.mjs';

const applications=[{_id:'app1',company:'Databricks, Inc.',title:'Forward Deployed Engineer',jobUrls:['https://www.linkedin.com/jobs/view/1'],lifecycle:{appliedAt:'2026-10-20T15:00:00Z'},submission:{by:'extension'},outcome:{status:'confirmed',confirmedAt:'2026-10-20T15:05:00Z'}}];
const swipes=[
 {job_url:'https://www.linkedin.com/jobs/view/1',direction:'applied',applied_at:'2026-10-20T15:01:00Z'},
 {job_url:'https://www.linkedin.com/jobs/view/2',direction:'applied',applied_at:'2026-10-24T12:00:00Z'},
 {job_url:'https://www.linkedin.com/jobs/view/2',direction:'applied',applied_at:'2026-10-24T13:00:00Z'},
 {job_url:'https://www.linkedin.com/jobs/view/3',direction:'left',swiped_at:'2026-10-24T12:00:00Z'}];
const jobs=[{job_url:'https://www.linkedin.com/jobs/view/2',company:'IBM',title:'AI Engineer',location:'New York, NY',site:'linkedin',resume:{pdf_path:'/x/resume.pdf'}}];
const events=[
 {receivedAt:'2026-10-22T10:00:00Z',kind:'assessment',subject:'Your Databricks assessment',companies:['Databricks'],state:'new',match:'app1'},
 {receivedAt:'2026-10-26T10:00:00Z',kind:'interview',subject:'IBM interview',companies:['IBM Corp'],state:'new'},
 {receivedAt:'2026-10-20T10:00:00Z',kind:'rejected',subject:'Before you applied',companies:['IBM'],state:'new'},
 {receivedAt:'2026-10-27T10:00:00Z',kind:'offer',subject:'dismissed',companies:['IBM'],state:'dismissed'}];

test('tracked and marked applications merge once, with employer mail matched',()=>{
 const rows=buildAppliedRows({applications,swipes,jobs,events});
 assert.equal(rows.length,2,'the swipe linked to a tracked application, the repeated mark and the left swipe add nothing');
 assert.deepEqual(rows.map(r=>r.company),['IBM','Databricks, Inc.'],'newest first');
 const ibm=rows[0],db=rows[1];
 assert.equal(ibm.via,'You marked it applied');assert.equal(ibm.outcome.status,'interview','mail before applying and dismissed mail are ignored');
 assert.equal(db.via,'Apply with Atriveo');assert.equal(db.outcome.status,'assessment');assert.equal(db.confirmed,true);
 assert.equal(db.mail.length,1);
});
test('company names match across suffixes and punctuation',()=>{assert.equal(companyKey('Databricks, Inc.'),companyKey('databricks'));assert.equal(companyKey('IBM Corp'),companyKey('I.B.M.'.replace(/\./g,'')) );});

function fakeDb(){const data={applications,job_swipes:swipes,inbox_events:events,jobs};return {collection:n=>({find:()=>({toArray:async()=>data[n]})})};}
test('filters, counts and the single-row view',async()=>{
 const now=Date.parse('2026-10-27T12:00:00Z');
 const all=await appliedHistory(fakeDb(),{now});
 assert.equal(all.total,2);assert.equal(all.counts.interview,1);assert.equal(all.counts.assessment,1);assert.equal(all.counts.none,0);assert.equal(all.last7,1,"calendar days Oct 21-27: only the Oct 24 one");
 const iv=await appliedHistory(fakeDb(),{outcome:'interview',now});assert.deepEqual(iv.rows.map(r=>r.company),['IBM']);
 assert.equal((await appliedHistory(fakeDb(),{q:'databr',now})).total,1);
 const one=await appliedHistory(fakeDb(),{key:'a:app1',now});assert.equal(one.row.mail[0].subject,'Your Databricks assessment');
 assert.equal((await appliedHistory(fakeDb(),{key:'a:nope',now})).ok,false);
});

test('your own mark counts like a reply; the newer of it and the mail wins; clear takes it away',async()=>{
 const rows=buildAppliedRows({applications,swipes,jobs,events,marks:[{key:'a:app1',status:'interview',at:'2026-10-23T09:00:00Z'}]});
 const dbRow=rows.find(r=>r.key==='a:app1');
 assert.deepEqual(dbRow.outcome,{status:'interview',at:'2026-10-23T09:00:00.000Z',manual:true},'newer than the assessment mail');
 const ibm=buildAppliedRows({applications,swipes,jobs,events,marks:[{key:rows.find(r=>r.company==='IBM').key,status:'rejected',at:'2026-10-25T09:00:00Z'}]}).find(r=>r.company==='IBM');
 assert.equal(ibm.outcome.status,'interview','the later interview mail wins over an older mark');
 const {setAppliedOutcome}=await import('../scripts/applied-history.mjs');
 const store=[];const db={collection:()=>({updateOne:async(f,u)=>{const i=store.findIndex(m=>m.key===f.key);if(i>=0)store[i]=u.$set;else store.push(u.$set);},deleteOne:async f=>{const i=store.findIndex(m=>m.key===f.key);if(i>=0)store.splice(i,1);}})};
 await setAppliedOutcome(db,{key:'a:app1',status:'offer',now:new Date('2026-10-28T00:00:00Z')});
 assert.deepEqual(store,[{key:'a:app1',status:'offer',at:'2026-10-28T00:00:00.000Z'}]);
 await setAppliedOutcome(db,{key:'a:app1',status:'clear'});assert.deepEqual(store,[]);
 await assert.rejects(()=>setAppliedOutcome(db,{key:'a:app1',status:'closed'}),/Unknown status/);
 await assert.rejects(()=>setAppliedOutcome(db,{key:'nope',status:'offer'}),/key is required/);
});

test('Today applied table: the last days by New York day, newest first, Reached out only from your own Yes',async()=>{
 const {appliedRecent,setAppliedReachout}=await import('../scripts/applied-history.mjs');
 const reach=[];
 const data={applications,job_swipes:swipes,inbox_events:events,jobs,applied_outcomes:[],applied_reachout:reach};
 const db={collection:n=>({find:()=>({toArray:async()=>data[n].map(x=>({...x}))}),updateOne:async(f,u)=>{const i=reach.findIndex(m=>m.key===f.key);if(i>=0)reach[i]=u.$set;else reach.push(u.$set);}})};
 const now=Date.parse('2026-10-26T03:00:00Z'); // Oct 25, 11 PM in New York
 const week=await appliedRecent(db,{now});
 assert.deepEqual(week.rows.map(r=>[r.company,r.day,r.reachedOut]),[['IBM','2026-10-24',false],['Databricks, Inc.','2026-10-20',false]]);
 assert.equal(week.rows[0].track!==undefined,true);
 assert.deepEqual((await appliedRecent(db,{now,days:2})).rows.map(r=>r.company),['IBM'],'Oct 24 and 25 only');
 await setAppliedReachout(db,{key:week.rows[0].key,reachedOut:true,now:new Date(now)});
 const after=await appliedRecent(db,{now});
 assert.equal(after.rows[0].reachedOut,true);assert.equal(after.rows[1].reachedOut,false);assert.equal(after.reachedOut,1);
 await setAppliedReachout(db,{key:week.rows[0].key,reachedOut:false});assert.equal((await appliedRecent(db,{now})).rows[0].reachedOut,false);
 await assert.rejects(()=>setAppliedReachout(db,{key:'a:app1',reachedOut:'yes'}),/true or false/);
 await assert.rejects(()=>setAppliedReachout(db,{key:'bad key',reachedOut:true}),/key is required/);
});

test('Gmail facts: an Outreach or Network email after applying is Email outreach; employer mail or an Outreach reply is a response',async()=>{
 const {gmailFacts,followUpDay}=await import('../scripts/applied-history.mjs');
 const rows=[{key:'a:1',appId:'1',jobUrl:'https://jobs.example.test/1',postingUrl:null,company:'Example Robotics',appliedAt:'2026-12-10T15:00:00Z',mail:[]},
  {key:'a:2',appId:'2',jobUrl:null,postingUrl:null,company:'Sample Labs, Inc.',appliedAt:'2026-12-10T15:00:00Z',mail:[{at:'2026-12-12T10:00:00.000Z',kind:'interview'}]},
  {key:'a:3',appId:'3',jobUrl:null,postingUrl:null,company:'Old Co',appliedAt:'2026-12-10T15:00:00Z',mail:[]}];
 const g=gmailFacts(rows,{outreach:[{applicationId:'1',sent:{at:'2026-12-11T09:00:00Z'},reply:{at:'2026-12-13T09:00:00Z'}},{companyKey:'oldco',sent:{at:'2026-11-01T09:00:00Z'}}],
  mails:[{personId:'p1',state:'sent',at:'2026-12-11T12:00:00Z'},{personId:'p2',state:'failed',at:'2026-12-11T12:00:00Z',referral:{company:'Old Co'}}],people:[{_id:'p1',company:'Sample Labs'}]});
 assert.deepEqual(g.get('a:1'),{sentAt:'2026-12-11T09:00:00Z',replyAt:'2026-12-13T09:00:00Z',replyKind:'reply'});
 assert.deepEqual(g.get('a:2'),{sentAt:'2026-12-11T12:00:00Z',replyAt:'2026-12-12T10:00:00.000Z',replyKind:'interview'},'a Network email to someone at the company');
 assert.deepEqual(g.get('a:3'),{sentAt:null,replyAt:null,replyKind:null},'mail before applying and a failed send do not count');
 assert.equal(followUpDay({appliedAt:'2026-12-10T15:00:00Z'}),'2026-12-17');
 assert.equal(followUpDay({appliedAt:'2026-12-10T15:00:00Z',linkedinAt:'2026-12-12T15:00:00Z'}),'2026-12-19','the latest step moves it');
 assert.equal(followUpDay({appliedAt:'2026-12-10T15:00:00Z',replied:true}),null);
});

test('the table: everything starts at No; your Email / Response override Gmail and null gives it back; comments are kept',async()=>{
 const {appliedRecent,setAppliedReachout}=await import('../scripts/applied-history.mjs');
 const reach=[];
 const data={applications,job_swipes:swipes,inbox_events:events,jobs,applied_outcomes:[],applied_reachout:reach,outreach:[],network_mail_log:[]};
 const db={collection:n=>({find:()=>({toArray:async()=>data[n].map(x=>({...x}))}),updateOne:async(f,u)=>{const i=reach.findIndex(m=>m.key===f.key);const doc={...(i>=0?reach[i]:{}),...u.$set};for(const k of Object.keys(u.$unset||{}))delete doc[k];if(i>=0)reach[i]=doc;else reach.push(doc);}})};
 const now=Date.parse('2026-10-26T03:00:00Z');
 let [ibm,dbx]=(await appliedRecent(db,{now})).rows;
 assert.equal(ibm.reachedOut,false);assert.deepEqual(ibm.email,{yes:false,auto:false,at:null});
 assert.equal(ibm.response.yes,true,'IBM sent an interview email');assert.equal(ibm.response.auto,true);assert.equal(ibm.response.kind,'interview');
 assert.equal(ibm.followUp,null,'no follow-up once they replied');assert.equal(dbx.comment,'');
 assert.deepEqual(ibm.resume,{path:'/x/resume.pdf',sha256:null});
 await setAppliedReachout(db,{key:ibm.key,response:false,email:true,comment:'  Talked to the recruiter\r\nat the fair  '});
 [ibm]=(await appliedRecent(db,{now})).rows;
 assert.deepEqual([ibm.response.yes,ibm.response.auto,ibm.email.yes,ibm.email.auto,ibm.comment],[false,false,true,false,'Talked to the recruiter\nat the fair']);
 assert.ok(ibm.followUp,'not replied any more, so a follow-up day');
 await setAppliedReachout(db,{key:ibm.key,response:null});
 [ibm]=(await appliedRecent(db,{now})).rows;assert.equal(ibm.response.yes,true,'back to what Gmail shows');assert.equal(ibm.comment,'Talked to the recruiter\nat the fair');
 await assert.rejects(()=>setAppliedReachout(db,{key:ibm.key,email:'yes'}),/true, false or null/);
 await assert.rejects(()=>setAppliedReachout(db,{key:ibm.key}),/Nothing to change/);
});

test('an application from the Resumes tab shows its company, role, place and resume, never the "pasted:" key as a link',async()=>{
 const sw=[
  {job_url:'pasted:7e91b82e55',direction:'applied',applied_at:'2026-12-18T23:54:34Z',source:'resume-builder',company:'J. J. Keller & Associates, Inc.',title:'Software Engineering',apply_link:null,resume_ref:'pasted:7e91b82e55'},
  {job_url:'https://dexian.com/jobs/full-stack-engineer-1/',direction:'applied',applied_at:'2026-12-18T20:00:00Z',source:'resume-builder',company:'Dexian',title:'Full Stack Engineer',apply_link:'https://dexian.com/jobs/full-stack-engineer-1/',resume_ref:'pasted:cc5ec152ee'},
  {job_url:'pasted:aaaaaa0000',direction:'applied',applied_at:'2026-12-18T19:00:00Z',source:'resume-builder',company:null,title:null,apply_link:null,resume_ref:'pasted:aaaaaa0000'}];
 const pasted=[{_id:'7e91b82e55',company:'J. J. Keller & Associates, Inc.',title:'Software Engineering',location:'Neenah, WI, US,'},{_id:'aaaaaa0000',company:'Lenovo',title:'AI Engineer',location:null}];
 const rows=buildAppliedRows({applications:[],swipes:sw,jobs:[],events:[],pasted});
 const [jj,dx,len]=rows;
 assert.equal(jj.company,'J. J. Keller & Associates, Inc.');assert.equal(jj.title,'Software Engineering');assert.equal(jj.location,'Neenah, WI, US');
 assert.equal(jj.postingUrl,null,'"pasted:…" is not a link');assert.equal(jj.applyUrl,null);assert.equal(jj.via,'Resumes tab');
 assert.match(jj.resume.path,/pasted\/7e91b82e55\/Atishay Kasliwal\.pdf$/);
 assert.equal(dx.company,'Dexian');assert.equal(dx.postingUrl,'https://dexian.com/jobs/full-stack-engineer-1/');assert.match(dx.resume.path,/pasted\/cc5ec152ee\//);
 assert.equal(len.company,'Lenovo','from the pasted resume when the mark has none');assert.equal(len.title,'AI Engineer');
 // Through the loader too: the mark's fields and the pasted resume are read from Mongo.
 const data={applications:[],job_swipes:sw,inbox_events:[],jobs:[],applied_outcomes:[],applied_reachout:[],builder_resumes:pasted,outreach:[],network_mail_log:[],network_people:[]};
 const db={collection:n=>({find:()=>({toArray:async()=>(data[n]||[]).map(x=>({...x}))})})};
 const {appliedRecent}=await import('../scripts/applied-history.mjs');
 const week=await appliedRecent(db,{now:Date.parse('2026-12-19T03:00:00Z')});
 assert.deepEqual(week.rows.map(r=>r.company),['J. J. Keller & Associates, Inc.','Dexian','Lenovo']);
 assert.equal(week.rows[0].location,'Neenah, WI, US');
});

test('a marked job with no job record and a non-web key never reads "Job on " with no site',()=>{
 const [r]=buildAppliedRows({applications:[],swipes:[{job_url:'track:software-engineer:2026-12-18T10:00:00.000Z',direction:'applied',applied_at:'2026-12-18T10:00:00Z',source:'resume-builder'}],jobs:[],events:[]});
 assert.equal(r.title,'A job you applied to');assert.equal(r.postingUrl,null);
});
