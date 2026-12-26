import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {chromium} from 'playwright';
import sharp from 'sharp';
import {start} from '../server/main.js';
import {projectInput,jobInput} from '../server/contracts.js';

// A fresh installation and a public reserved example domain keep capture assets free of customer data.
const directory=mkdtempSync(join(tmpdir(),'opengeo-preview-'));
writeFileSync(join(directory,'secret'),randomBytes(48));
process.env.OPENGEO_SECRET_FILE=join(directory,'secret');
let runtime: Awaited<ReturnType<typeof start>> | undefined;
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try{
 runtime=await start({directory,port:0});
 await runtime.runner.stop();runtime.scheduler.stop();
 runtime.usage.setEnabled(false);
 runtime.store.set('cachedWebsiteIcons',false);
 const project=runtime.store.createProject(projectInput.parse({domain:'example.com',brand:'Example Domain'}));
 runtime.store.set('onboarding',{completed:true});
 const job=runtime.store.enqueue(jobInput.parse({projectId:project.id,kind:'audit'}),'preview-audit');
 await runtime.runner.tick();
 if(runtime.store.job(job.id).status!=='completed')throw new Error('The public example audit did not complete; do not replace it with fabricated results.');
 const pages=runtime.store.pages(project.id,job.id);
 if(!pages.some(page=>page.status===200 && page.title==='Example Domain'))throw new Error('Missing public example page evidence.');
 browser=await chromium.launch({...(process.env.OPENGEO_TEST_BROWSER ? {executablePath:process.env.OPENGEO_TEST_BROWSER} : {channel:'chrome'}),headless:true});
 const context=await browser.newContext({viewport:{width:1360,height:960},deviceScaleFactor:2,serviceWorkers:'block'});
 const origin=runtime.app.server.address();
 if(!origin || typeof origin==='string' || origin.address!=='127.0.0.1')throw new Error('Preview requires a local server');
 const url='http://127.0.0.1:'+origin.port;
 await context.route('**/*',route=>new URL(route.request().url()).origin===url?route.continue():route.abort());
 const page=await context.newPage();
 await page.goto(url);
 await page.getByRole('heading',{name:'Overview',exact:true}).waitFor();
 await page.getByRole('button',{name:'Refresh workspace',exact:true}).click();
 await page.locator('.workspace-loading').waitFor({state:'hidden'});
 await page.getByRole('heading',{name:'Your website at a glance',exact:true}).waitFor();
 // Keep the previous public set intact if any screen fails to load.
 const images=new Map<string, Buffer>();
 async function capture(name:string) {
  await page.setViewportSize({width:1360,height:960});
  await page.evaluate(()=>document.fonts.ready);
  const height=await page.locator('main').evaluate(element=>Math.ceil(element.scrollHeight+element.getBoundingClientRect().top));
  await page.setViewportSize({width:1360,height:Math.max(960,height)});
  const png=await page.locator('.shell').screenshot({animations:'disabled'});
  images.set(name,await sharp(png).resize({width:2040}).webp({quality:76}).toBuffer());
 }
 await capture('workspace-preview');
 await page.getByRole('button',{name:'Pages',exact:true}).click();
 await page.getByRole('tabpanel').getByRole('button',{name:/Example Domain/}).first().waitFor();
 await capture('audit-preview');
 await page.getByRole('button',{name:'App settings',exact:true}).click();
 await page.getByRole('heading',{name:'Your connections',exact:true}).waitFor();
 await capture('provider-preview');
 for(const [name,bytes] of images)writeFileSync('assets/'+name+'.webp',bytes);
 console.log(JSON.stringify({auditPages:pages.length,findings:runtime.store.findings(project.id).length,images:[...images.keys()]}));
}finally{
 try{await browser?.close();}
 finally{try{await runtime?.app.close();}finally{rmSync(directory,{recursive:true,force:true});}}
}
