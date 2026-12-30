import { test, expect, type Page, type Locator } from '@playwright/test';
import { layerTool } from './menu-helpers';
import { rasterPoint, alpha, seedImage } from './raster-helpers';
import { unzipSync, strFromU8 } from 'fflate';
// Nav entries for direct children are labeled "child: <name>".
const entryName = (name: string) => new RegExp(`^(child: )?${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
const button = (page:Page,name:string) => page.getByRole('button',{ name: entryName(name) });
async function create(page:Page,name:string) {
  await page.goto('/'); await button(page,'+ file/folder').click();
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
  await page.goto('/');await button(page,'+ file/folder').click();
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
test('the shape tool draws lines, outlines and filled shapes on a raster layer',async({page})=>{
  await create(page,'figures');
  await page.getByLabel('width in pixels').fill('400');await page.getByLabel('height in pixels').fill('200');await button(page,'create canvas').click();
  const canvas=await openVisual(page,'figures');
  await expect(button(page,'line')).toHaveCount(0);
  // Lines are one of the shapes: the shape tool again opens its settings.
  await button(page,'shape (rectangle)').click();await button(page,'shape (rectangle)').click();
  await page.getByRole('button',{name:'line',exact:true}).click();await page.keyboard.press('Escape');
  expect(await canvas.evaluate(node=>{const editor=(node as unknown as {visualEditor:{state:{tool:string;shape:string};activeLayer:{entry:{kind:string}}}}).visualEditor;return [editor.state.tool,editor.state.shape,editor.activeLayer.entry.kind];})).toEqual(['shape','line','raster']);
  await drag(page,canvas,[[40,50],[160,50]]);
  await expect.poll(()=>alpha(canvas,100,50)).toBeGreaterThan(0);
  await canvas.evaluate(node=>(node as unknown as {visualEditor:{setState(patch:object):void}}).visualEditor.setState({shape:'rectangle'}));
  await drag(page,canvas,[[220,40],[340,140]]);
  await expect.poll(()=>alpha(canvas,220,90)).toBeGreaterThan(0);
  await expect.poll(()=>alpha(canvas,280,40)).toBeGreaterThan(0);
  expect(await alpha(canvas,280,90)).toBe(0);
  await button(page,'shape (rectangle)').click();
  await button(page,'fill shape').click();await page.keyboard.press('Escape');
  await expect(button(page,'shape (rectangle)')).toHaveAttribute('title',/filled/);
  await drag(page,canvas,[[40,120],[160,190]]);
  await expect.poll(()=>alpha(canvas,100,155)).toBeGreaterThan(0);
});
test('the bucket fills an enclosed area with the brush color, and again puts it away',async({page})=>{
  await create(page,'bucket');
  await page.getByLabel('width in pixels').fill('400');await page.getByLabel('height in pixels').fill('200');await button(page,'create canvas').click();
  const canvas=await openVisual(page,'bucket');
  await canvas.evaluate(node=>{
    const editor=(node as unknown as {visualEditor:{setState(patch:object):void;beginStroke(x:number,y:number,p:number,tool:string):boolean;strokeTo(x:number,y:number,p:number):void;endStroke():void}}).visualEditor;
    editor.setState({shape:'rectangle',color:'#202733'});editor.beginStroke(100,40,1,'shape');editor.strokeTo(300,160,1);editor.endStroke();
  });
  await button(page,'bucket').click();
  await expect(button(page,'bucket')).toHaveAttribute('aria-pressed','true');
  const inside=await rasterPoint(canvas,200,100);await page.mouse.click(inside.x,inside.y);
  await expect.poll(()=>alpha(canvas,200,100)).toBe(255);
  expect(await alpha(canvas,20,20)).toBe(0);
  await button(page,'bucket').click();
  await expect(button(page,'bucket')).toHaveAttribute('aria-pressed','false');
});
test('flip mirrors the view only, and drawing lands where it is seen',async({page})=>{
  await create(page,'flip');
  await page.getByLabel('width in pixels').fill('400');await page.getByLabel('height in pixels').fill('200');await button(page,'create canvas').click();
  const canvas=await openVisual(page,'flip');
  await button(page,'flip').click();
  await expect(button(page,'flip')).toHaveAttribute('aria-pressed','true');
  await expect(canvas.locator('canvas.visual-canvas')).toHaveClass(/flipped/);
  // Screen-left of the canvas is document-right.
  const point=await canvas.evaluate(node=>{const view=(node as unknown as {visualView:{toViewport(x:number,y:number):[number,number]}}).visualView,rect=node.getBoundingClientRect(),[x,y]=view.toViewport(300.5,100.5);return{x:rect.x+x,y:rect.y+y};});
  await page.mouse.move(point.x,point.y);await page.mouse.down();await page.mouse.move(point.x+2,point.y,{steps:2});await page.mouse.up();
  await expect.poll(()=>alpha(canvas,300,100)).toBeGreaterThan(0);
  const drawn=await canvas.evaluate(node=>(node as unknown as {visualEditor:{undo():boolean}}).visualEditor.undo());
  expect(drawn).toBe(true);
  await button(page,'flip').click();
  await expect(canvas.locator('canvas.visual-canvas')).not.toHaveClass(/flipped/);
});
test('the ruler keeps strokes out and opens its config bar when tapped',async({page})=>{
  await create(page,'ruler');
  await page.getByLabel('width in pixels').fill('400');await page.getByLabel('height in pixels').fill('200');await button(page,'create canvas').click();
  const canvas=await openVisual(page,'ruler');
  await button(page,'ruler').click();
  const glass=canvas.locator('.ruler-glass');await expect(glass).toBeVisible();
  // Lay it level across the middle, then draw down through it.
  await canvas.evaluate(node=>{(node as unknown as {visualEditor:{ruler:object}}).visualEditor.ruler={kind:'straight',x:200,y:100,rx:150,ry:1,angle:0};});
  const ruler=await canvas.evaluate(node=>(node as unknown as {visualEditor:{ruler:{rx:number;ry:number}}}).visualEditor.ruler);
  expect(ruler.ry).toBeCloseTo(ruler.rx/16);
  await drag(page,canvas,[[120,40],[120,100],[140,160]]);
  await expect.poll(()=>alpha(canvas,120,60)).toBeGreaterThan(0);
  expect(await alpha(canvas,130,100)).toBe(0);
  expect(await alpha(canvas,140,150)).toBe(0);
  await glass.click({position:{x:20,y:5}});
  await expect(page.getByRole('slider',{name:'rotate',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'circle ruler',exact:true}).click();
  await expect(canvas.locator('[data-ruler="circle"] .ruler-glass')).toBeVisible();
  await button(page,'hide ruler').click();
  await expect(glass).toHaveCount(0);await expect(button(page,'ruler')).toHaveAttribute('aria-pressed','false');
});
test('eyedropper is a momentary brush ability: hollow until it samples, it previews in a ring while held, gives the color to the brush on release, and samples where the brush settings say',async({page})=>{
  await create(page,'eyedropper');
  await page.getByLabel('width in pixels').fill('400');await page.getByLabel('height in pixels').fill('200');await button(page,'create canvas').click();
  const canvas=await openVisual(page,'eyedropper');
  await canvas.evaluate(node=>{
    const editor=(node as unknown as {visualEditor:{state:{color:string};activeLayer:{id:string};setState(patch:object):void;beginStroke(x:number,y:number,p:number,tool:string):boolean;strokeTo(x:number,y:number,p:number):void;endStroke():void;addLayer(kind:string):void;updateLayer(id:string,patch:object):void}}).visualEditor;
    editor.setState({color:'#e03131'});editor.beginStroke(80,100,1,'brush');editor.strokeTo(120,100,1);editor.endStroke();
    editor.setState({color:'#2f9e44'});editor.beginStroke(280,100,1,'brush');editor.strokeTo(320,100,1);editor.endStroke();
    editor.addLayer('raster');editor.setState({color:'#1c7ed6'});editor.beginStroke(80,100,1,'brush');editor.strokeTo(120,100,1);editor.endStroke();editor.updateLayer(editor.activeLayer.id,{opacity:.5});
  });
  const sample=(x:number,y:number)=>canvas.evaluate((node,[x,y])=>(node as unknown as {visualEditor:{sampleColor(x:number,y:number):string}}).visualEditor.sampleColor(x,y),[x,y]);
  const expectedAll=await sample(100,100),green=await sample(300,100);
  const state=()=>canvas.evaluate(node=>{const {tool,color}=(node as unknown as {visualEditor:{state:{tool:string;color:string}}}).visualEditor.state;return {tool,color};});
  const rgb=(hex:string)=>page.evaluate((hex)=>{const node=document.createElement('span');node.style.color=hex;document.body.append(node);const rgb=getComputedStyle(node).color;node.remove();return rgb;},hex);
  const eyedropper=button(page,'eyedropper'),glass=eyedropper.locator('svg[data-icon="eyedropper"] .eyedropper-glass');
  const glassColor=()=>glass.evaluate(node=>getComputedStyle(node).fill);
  await expect(eyedropper.locator('svg[data-icon="eyedropper"]')).toBeVisible();
  // Not sampling, the glass is hollow whatever the current tool's color.
  await expect.poll(glassColor).toBe('none');
  await eyedropper.click();await expect(eyedropper).toHaveAttribute('aria-pressed','true');
  await expect.poll(glassColor).toBe('none');
  const ring=page.locator('.eyedropper-ring');await expect(ring).toHaveCount(0);
  // Held on the canvas, the eyedropper follows the color under the pointer and cannot be pressed.
  const at=await rasterPoint(canvas,100,100),other=await rasterPoint(canvas,300,100);
  await page.mouse.move(at.x,at.y);await page.mouse.down();
  await expect.poll(glassColor).toBe(await rgb(expectedAll));await expect(eyedropper).toBeDisabled();
  // A ring 6 min-box wide around the pointer shows the sampled color.
  const minBox=await ring.evaluate(node=>parseFloat(getComputedStyle(node).getPropertyValue('--min-box'))||0);
  const center=async()=>{const box=(await ring.boundingBox())!;return [Math.round(box.x+box.width/2),Math.round(box.y+box.height/2),Math.round(box.width)];};
  await expect.poll(center).toEqual([Math.round(at.x),Math.round(at.y),Math.round(minBox*6)]);
  await page.mouse.move(other.x,other.y,{steps:5});
  await expect.poll(glassColor).toBe(await rgb(green));
  await expect.poll(center).toEqual([Math.round(other.x),Math.round(other.y),Math.round(minBox*6)]);
  expect((await state()).color).toBe('#1c7ed6');
  await page.mouse.up();
  // Lifted, the brush has the color and is active again; the eyedropper is put away.
  await expect.poll(state).toEqual({tool:'brush',color:green});
  await expect(eyedropper).toHaveAttribute('aria-pressed','false');await expect(eyedropper).toBeEnabled();
  await expect(ring).toHaveCount(0);await expect.poll(glassColor).toBe('none');
  await page.mouse.click(at.x,at.y);await expect.poll(()=>alpha(canvas,100,100)).toBeGreaterThan(0);
  expect((await state()).color).toBe(green);
  // Pressing the eyedropper again puts it away without picking.
  await eyedropper.click();await eyedropper.click();await expect(eyedropper).toHaveAttribute('aria-pressed','false');
  // Where it samples is a setting of the brush.
  await canvas.evaluate(node=>(node as unknown as {visualEditor:{undo():void}}).visualEditor.undo());
  await button(page,'brush 1').click();
  await expect(button(page,'all layers')).toHaveAttribute('aria-pressed','true');
  await button(page,'active layer').click();await page.keyboard.press('Escape');
  await eyedropper.click();await page.mouse.click(at.x,at.y);
  await expect.poll(state).toEqual({tool:'brush',color:'#1c7ed6'});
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
  await button(page,'layer').click();await layerTool(page, '+ layer').click();await page.keyboard.press('Escape');expect(await alpha(canvas,100,50)).toBe(0);await drag(page,canvas,[[50,100],[150,100]]);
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
