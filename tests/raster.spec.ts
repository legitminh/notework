import { test, expect, type Page, type Locator } from '@playwright/test';
import { rasterPoint, alpha, seedImage } from './raster-helpers';
import { unzipSync, strFromU8 } from 'fflate';
// Nav entries for direct children are labeled "child: <name>".
const entryName = (name: string) => new RegExp(`^(child: )?${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
const button = (page:Page,name:string) => page.getByRole('button',{ name: entryName(name) });
async function create(page:Page,name:string) {
  await page.goto('/'); await button(page,'add file/folder').click();
  await page.getByLabel('name',{exact:true}).fill(name); await button(page,'create visual document').click();
}
async function openVisual(page:Page,name:string) {
  await page.locator('.file-navigation-row').filter({has:button(page,`${name}.visual`)}).locator('[data-action="open"] button').click();
  const canvas=page.getByRole('img',{name:`drawing canvas for ${name}.visual`});await expect(canvas.locator('canvas.visual-canvas')).toBeVisible();return canvas;
}
async function drag(page:Page,canvas:Locator,points:number[][]) {
  for (const [i,p] of points.entries()) { const at=await rasterPoint(canvas,p[0],p[1]);await page.mouse.move(at.x,at.y,{steps:i?5:1});if(!i)await page.mouse.down(); } await page.mouse.up();
}
async function imported(page:Page) {
  await page.goto('/');await button(page,'add file/folder').click();
  await page.getByLabel('name',{exact:true}).fill('pixels.txt');await button(page,'create text file').click();await page.locator('[data-action="open"] button').click();
  const data=await page.evaluate(async()=>{const c=document.createElement('canvas');c.width=400;c.height=200;const ctx=c.getContext('2d')!;ctx.fillStyle='red';ctx.fillRect(0,0,400,200);return [...new Uint8Array(await(await new Promise<Blob>(r=>c.toBlob(b=>r(b!)))).arrayBuffer())]});
  await page.getByLabel('image file to insert').setInputFiles({name:'pixels.png',mimeType:'image/png',buffer:Buffer.from(data)});
  const canvas=page.getByRole('img',{name:/drawing canvas for pixels-.*\.png/});await expect(canvas.locator('canvas')).toBeVisible();return canvas;
}
test('new canvas dimensions use viewport initially, validate, remember, and keep canvas visible at minimum zoom',async({page})=>{
  await create(page,'sized');
  const viewport=page.viewportSize()!;
  await expect(page.getByLabel('width in pixels')).toHaveValue(String(viewport.width));await expect(page.getByLabel('height in pixels')).toHaveValue(String(viewport.height));
  await page.getByLabel('width in pixels').fill('0');await expect(button(page,'create canvas')).toBeDisabled();
  await page.getByLabel('width in pixels').fill('400');await page.getByLabel('height in pixels').fill('200');await page.getByLabel('height in pixels').press('Enter');
  await expect(page.getByRole('heading',{name:'sized/',exact:true})).toBeVisible();
  const canvas=await openVisual(page,'sized');
  await canvas.hover();for(let i=0;i<15;i++)await page.mouse.wheel(0,1000);
  await expect.poll(async()=>Number(await canvas.getAttribute('data-raster-zoom'))*400).toBeCloseTo(await page.evaluate(()=>parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--min-box'))),0);
  await button(page,'editor').click();await button(page,'pan').click();const box=(await canvas.boundingBox())!;
  await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();await page.mouse.move(box.x+box.width+1000,box.y-1000);await page.mouse.up();
  expect(await canvas.evaluate(node=>{const view=(node as unknown as {visualView:{toScreen(x:number,y:number):[number,number]}}).visualView,a=node.getBoundingClientRect(),[l,t]=view.toScreen(0,0),[r,b]=view.toScreen(400,200);return a.left+r>a.left&&a.left+l<a.right&&a.top+b>a.top&&a.top+t<a.bottom})).toBe(true);
  await button(page,'exit').click();await button(page,'home').click();await create(page,'remember');
  await expect(page.getByLabel('width in pixels')).toHaveValue('400');await expect(page.getByLabel('height in pixels')).toHaveValue('200');
});
test('line and shape tools draw on a raster layer',async({page})=>{
  await create(page,'figures');
  await page.getByLabel('width in pixels').fill('400');await page.getByLabel('height in pixels').fill('200');await button(page,'create canvas').click();
  const canvas=await openVisual(page,'figures');
  await button(page,'line').click();
  expect(await canvas.evaluate(node=>{const editor=(node as unknown as {visualEditor:{state:{tool:string};activeLayer:{entry:{kind:string}}}}).visualEditor;return [editor.state.tool,editor.activeLayer.entry.kind];})).toEqual(['line','raster']);
  await drag(page,canvas,[[40,50],[160,50]]);
  await expect.poll(()=>alpha(canvas,100,50)).toBeGreaterThan(0);
  await button(page,'shape (rectangle)').click();await drag(page,canvas,[[220,40],[340,140]]);
  await expect.poll(()=>alpha(canvas,220,90)).toBeGreaterThan(0);
  await expect.poll(()=>alpha(canvas,280,40)).toBeGreaterThan(0);
});
test('eyedropper samples all layers by default, can sample the active layer, and shows the picked color',async({page})=>{
  await create(page,'eyedropper');
  await page.getByLabel('width in pixels').fill('400');await page.getByLabel('height in pixels').fill('200');await button(page,'create canvas').click();
  const canvas=await openVisual(page,'eyedropper');
  await canvas.evaluate(node=>{
    const editor=(node as unknown as {visualEditor:{state:{color:string};activeLayer:{id:string};setState(patch:object):void;beginStroke(x:number,y:number,p:number,tool:string):boolean;strokeTo(x:number,y:number,p:number):void;endStroke():void;addLayer(kind:string):void;updateLayer(id:string,patch:object):void}}).visualEditor;
    editor.setState({color:'#e03131'});editor.beginStroke(80,100,1,'brush');editor.strokeTo(120,100,1);editor.endStroke();
    editor.addLayer('raster');editor.setState({color:'#1c7ed6'});editor.beginStroke(80,100,1,'brush');editor.strokeTo(120,100,1);editor.endStroke();editor.updateLayer(editor.activeLayer.id,{opacity:.5});
  });
  const expectedAll=await canvas.evaluate(node=>(node as unknown as {visualEditor:{sampleColor(x:number,y:number):string}}).visualEditor.sampleColor(100,100));
  await button(page,'eyedropper').click();
  const at=await rasterPoint(canvas,100,100);await page.mouse.click(at.x,at.y);
  const color=()=>canvas.evaluate(node=>(node as unknown as {visualEditor:{state:{color:string}}}).visualEditor.state.color);
  await expect.poll(color).toBe(expectedAll);
  const fill=page.locator('svg[data-icon="eyedropper"] .tool-icon-fill');
  await expect.poll(()=>fill.evaluate(node=>getComputedStyle(node).fill)).toBe(await page.evaluate((hex)=>{const node=document.createElement('span');node.style.color=hex;document.body.append(node);const rgb=getComputedStyle(node).color;node.remove();return rgb;},expectedAll));
  await button(page,'eyedropper').click();
  await expect(button(page,'all layers')).toHaveAttribute('aria-pressed','true');
  await button(page,'active layer').click();await page.keyboard.press('Escape');
  await page.mouse.click(at.x,at.y);
  await expect.poll(color).toBe('#1c7ed6');
});
test('reference images upload, crop, move, zoom, configure, and persist outside the artwork',async({page})=>{
  await create(page,'references');
  await page.getByLabel('width in pixels').fill('400');await page.getByLabel('height in pixels').fill('200');await button(page,'create canvas').click();
  let canvas=await openVisual(page,'references');
  await button(page,'reference').click();
  let setup=page.getByRole('dialog',{name:'reference setup'});await expect(setup).toBeVisible();
  const image=Buffer.from(await page.evaluate(async()=>{const canvas=document.createElement('canvas');canvas.width=80;canvas.height=40;const context=canvas.getContext('2d')!;context.fillStyle='#e03131';context.fillRect(0,0,40,40);context.fillStyle='#1c7ed6';context.fillRect(40,0,40,40);const blob=await new Promise<Blob>(resolve=>canvas.toBlob(value=>resolve(value!),'image/png'));return [...new Uint8Array(await blob.arrayBuffer())]}));
  await setup.locator('input[type="file"]').setInputFiles({name:'photo.png',mimeType:'image/png',buffer:image});
  await expect(setup.getByAltText('crop preview')).toBeVisible();
  await setup.getByRole('button',{name:/trim left$/}).click();
  await setup.getByRole('button',{name:/use reference$/}).click();
  let windows=canvas.locator('.reference-window');await expect(windows).toHaveCount(1);
  expect(await canvas.evaluate(node=>(node as unknown as {visualEditor:{references:{entry:{width:number;height:number}}[]}}).visualEditor.references[0].entry.width)).toBeLessThan(80);
  const scale=()=>canvas.evaluate(node=>(node as unknown as {visualEditor:{references:{entry:{scale:number}}[]}}).visualEditor.references[0].entry.scale);
  const beforeScale=await scale();await windows.first().hover();await page.mouse.wheel(0,-80);await expect.poll(scale).toBeGreaterThan(beforeScale);
  const position=()=>canvas.evaluate(node=>{const entry=(node as unknown as {visualEditor:{references:{entry:{x:number;y:number}}[]}}).visualEditor.references[0].entry;return `${entry.x},${entry.y}`});
  const beforePosition=await position(),before=await windows.first().boundingBox();await page.mouse.move(before!.x+20,before!.y+20);await page.mouse.down();await page.mouse.move(before!.x-35,before!.y+35);await page.mouse.up();
  await expect.poll(position).not.toBe(beforePosition);
  await windows.first().getByRole('button',{name:'configure reference'}).click();
  setup=page.getByRole('dialog',{name:'reference setup'});await expect(setup.getByRole('button',{name:/replace selected reference$/})).toBeVisible();await expect(setup.getByRole('button',{name:/save as additional reference$/})).toBeVisible();await expect(setup.getByRole('button',{name:/delete selected reference$/})).toBeVisible();
  await setup.getByRole('button',{name:/save as additional reference$/}).click();await expect(windows).toHaveCount(2);
  await canvas.locator('.reference-window.selected').getByRole('button',{name:'configure reference'}).click();setup=page.getByRole('dialog',{name:'reference setup'});await setup.getByRole('button',{name:/delete selected reference$/}).click();await expect(windows).toHaveCount(1);await setup.getByRole('button',{name:/back$/}).first().click();
  await button(page,'exit').click();await button(page,'..').click();await expect(button(page,'references.photo.png')).toBeVisible();
  canvas=await openVisual(page,'references');windows=canvas.locator('.reference-window');await expect(windows).toHaveCount(1);
  expect(await canvas.evaluate(node=>(node as unknown as {visualEditor:{references:unknown[]}}).visualEditor.references.length)).toBe(1);
});
test('lasso deletes only enclosed imported pixels; undo and redo restore the operation',async({page})=>{
  const canvas=await imported(page);await button(page,'lasso').click();
  await drag(page,canvas,[[100,50],[200,50],[200,150],[100,150],[100,50]]);
  await button(page,'clear selected pixels').click();expect(await alpha(canvas,150,100)).toBe(0);expect(await alpha(canvas,99,100)).toBe(255);expect(await alpha(canvas,250,100)).toBe(255);
  await button(page,'undo').click();expect(await alpha(canvas,150,100)).toBe(255);await button(page,'redo').click();expect(await alpha(canvas,150,100)).toBe(0);
  await button(page,'exit').click();await expect(page.getByRole('textbox',{name:'edit pixels.txt'})).toBeVisible();
});
test('lasso moves and resizes pixels within its bounds and preserves surrounding pixels',async({page})=>{
  const canvas=await imported(page);await button(page,'lasso').click();
  await drag(page,canvas,[[100,50],[200,50],[200,150],[100,150],[100,50]]);
  await drag(page,canvas,[[150,100],[250,100]]);
  expect(await alpha(canvas,150,100)).toBe(0);expect(await alpha(canvas,250,100)).toBe(255);expect(await alpha(canvas,50,100)).toBe(255);
  await button(page,'undo').click();expect(await alpha(canvas,150,100)).toBe(255);
  await drag(page,canvas,[[100,50],[200,50],[200,150],[100,150],[100,50]]);
  await drag(page,canvas,[[200,150],[150,100]]);
  expect(await alpha(canvas,175,125)).toBe(0);expect(await alpha(canvas,125,75)).toBe(255);expect(await alpha(canvas,250,100)).toBe(255);
  await button(page,'undo').click();expect(await alpha(canvas,175,125)).toBe(255);
});
test('ORA uses pixel layers with undo across layer switches and layer operations',async({page})=>{
  await page.goto('/');await seedImage(page,'layered.ora',400,200);await page.locator('[data-action="open"] button').click();
  const canvas=page.getByRole('img',{name:'drawing canvas for layered.ora'});await expect(canvas.locator('canvas')).toBeVisible();
  await drag(page,canvas,[[50,50],[150,50]]);expect(await alpha(canvas,100,50)).toBe(255);
  await button(page,'layer').click();await button(page,'add layer').click();await page.keyboard.press('Escape');expect(await alpha(canvas,100,50)).toBe(0);await drag(page,canvas,[[50,100],[150,100]]);
  await button(page,'undo').click();expect(await alpha(canvas,100,100)).toBe(0);await button(page,'undo').click();await expect(canvas.locator('canvas.visual-canvas')).toBeVisible();expect(await canvas.evaluate(node=>(node as unknown as {visualEditor:{layers:unknown[]}}).visualEditor.layers.length)).toBe(1);expect(await alpha(canvas,100,50)).toBe(255);
  await button(page,'undo').click();expect(await alpha(canvas,100,50)).toBe(0);await button(page,'redo').click();expect(await alpha(canvas,100,50)).toBe(255);
});

test('ORA layer blend modes are chosen in the layer menu and saved as composite-op',async({page})=>{
  await page.goto('/');await seedImage(page,'blended.ora',100,100,2);await page.locator('[data-action="open"] button').click();
  const canvas=page.getByRole('img',{name:'drawing canvas for blended.ora'});await expect(canvas.locator('canvas')).toBeVisible();
  const blend=()=>canvas.evaluate(node=>(node as unknown as {visualEditor:{activeLayer:{entry:{blend?:string}}}}).visualEditor.activeLayer.entry.blend);
  await button(page,'layer').click();
  const trigger=page.locator('[data-choice="blend mode"] .subkeyframe-trigger');
  await expect(trigger).toHaveText(/blend mode: normal/);
  await trigger.click();
  const options=page.locator('[data-choice="blend mode"] [data-choice-option]');
  await expect(options).toHaveText(['normal','add','multiply','screen','overlay','darken','lighten','color dodge','color burn','hard light','soft light','difference','exclusion','hue','saturation','color','luminosity']);
  await options.filter({hasText:/^multiply$/}).click();
  await expect.poll(blend).toBe('multiply');
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+s');
  await expect.poll(async()=>{
    const bytes=await page.evaluate(async()=>{
      const documents=await(await(await navigator.storage.getDirectory()).getDirectoryHandle('notework')).getDirectoryHandle('documents');
      async function find(folder:FileSystemDirectoryHandle):Promise<File|undefined>{
        for await(const entry of (folder as unknown as {values():AsyncIterable<FileSystemHandle>}).values()){
          if(entry.kind==='directory'){const found=await find(entry as FileSystemDirectoryHandle);if(found)return found;}
          else if(entry.name==='blended.ora')return (entry as FileSystemFileHandle).getFile();
        }
      }
      const file=await find(documents);return file?Array.from(new Uint8Array(await file.arrayBuffer())):[];
    });
    if(!bytes.length)return '';
    try{return strFromU8(unzipSync(new Uint8Array(bytes))['stack.xml']);}catch{return '';}
  }).toMatch(/name="layer 2"[^>]*composite-op="svg:multiply"/);
  await button(page,'undo').click();await expect.poll(blend).toBeUndefined();
});

test('raster touch taps undo/redo while a pinch with one stationary finger preserves ink',async({page,context})=>{
  await page.goto('/');await seedImage(page,'gestures.png',400,200);await page.locator('[data-action="open"] button').click();
  const canvas=page.getByRole('img',{name:'drawing canvas for gestures.png'});await expect(canvas.locator('canvas')).toBeVisible();
  await drag(page,canvas,[[50,50],[150,50]]);
  const cdp=await context.newCDPSession(page),frame=(await canvas.boundingBox())!;
  // Real touch input (pointer and touch events), as on a tablet.
  const tap=async(count:number)=>{
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:Array.from({length:count},(_,i)=>({id:i+1,x:frame.x+30+i*30,y:frame.y+30}))});
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  };
  await tap(2);expect(await alpha(canvas,100,50)).toBe(0);await tap(3);expect(await alpha(canvas,100,50)).toBe(255);
  const before=Number(await canvas.getAttribute('data-raster-zoom')),box=(await canvas.boundingBox())!,protocol=await context.newCDPSession(page);
  const a={id:1,x:box.x+100,y:box.y+80},b={id:2,x:box.x+200,y:box.y+80};
  await protocol.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[a,b]});
  await protocol.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[a,{...b,x:b.x+50}]});
  await protocol.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  expect(Number(await canvas.getAttribute('data-raster-zoom'))).toBeGreaterThan(before);expect(await alpha(canvas,100,50)).toBe(255);
});
