import assert from 'node:assert/strict';
import {app} from 'electron';
import {readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {decodeInitialization} from '../../../../services/core/src/app/electron-protocol.mjs';
import {startNativeDesktop} from './native-start.js';

/** Finite isolated acceptance over the production document route and real input.
 * No editor port, alternate markup or write gateway is injected. */
export async function verifyNoteEditor(applicationRoot: string): Promise<void> {
  const directory = app.getPath('userData'), output = process.env.RA_MIGRATION_OUTPUT;
  if (output === undefined) throw new Error('NOTE_EDITOR_VERIFICATION_OUTPUT_REQUIRED');
  const initialization = decodeInitialization(JSON.parse(await readFile(path.join(directory,'core-initialization.json'),'utf8')));
  const input: unknown = JSON.parse(await readFile(path.join(directory,'note-editor-input.json'),'utf8'));
  assert.ok(input !== null && typeof input === 'object' && 'phase' in input && (input.phase === 'initial' || input.phase === 'reopen' || input.phase === 'quit-reopen'));
  const phase = input.phase;
  const {window,core,bridge} = await startNativeDesktop(applicationRoot,initialization,false);
  const checkpoint = (name: string) => console.info('NOTE_EDITOR_CHECKPOINT: ' + name);
  const marker = 'Synthetic note editor 正文保存';
  const closing = '，关闭门控输入';
  const quitting = '，退出门控输入';
  let pageId: string | undefined;
  try {
    await bridge.whenSubscribed('app-quit-request'); checkpoint('startup-ready');
    const created: unknown = phase === 'initial' ? await window.webContents.executeJavaScript(`(async()=>{
      const reply=await window.researchAssistantDesktop.invoke('create_note_page',JSON.stringify({draft:{title:'Editor acceptance note'}}));
      if(!reply.ok)throw new Error('NOTE_EDITOR_CREATE_FAILED');return JSON.parse(reply.result.json).page.id;
    })()`) : 'pageId' in input ? input.pageId : undefined;
    assert.ok(typeof created === 'string' && /^[a-f0-9-]{36}$/u.test(created)); pageId=created;
    await window.webContents.executeJavaScript(`window.dispatchEvent(new CustomEvent('research-assistant:open-note-page',{detail:{targetId:${JSON.stringify(pageId)},workspace:true,pinned:true}}))`);
    await window.webContents.executeJavaScript(`(async()=>{
      const deadline=performance.now()+25000;
      while(performance.now()<deadline){const editor=[...document.querySelectorAll('.bn-editor[contenteditable="true"]')].find(node=>node.getBoundingClientRect().height>0);
        if(editor)return true;await new Promise(resolve=>setTimeout(resolve,30));}
      throw new Error('NOTE_EDITOR_NOT_MOUNTED: '+JSON.stringify({editors:document.querySelectorAll('[contenteditable]').length,alerts:[...document.querySelectorAll('[role=alert],.inline-error')].map(node=>node.textContent?.slice(0,200))}));
    })()`); checkpoint('editor-mounted');
    window.show(); window.focus(); window.webContents.focus();
    const focusParagraphEnd = async (): Promise<void> => {
      await window.webContents.executeJavaScript(`(()=>{
        const editor=[...document.querySelectorAll('.bn-editor[contenteditable="true"]')].find(node=>node.getBoundingClientRect().height>0);
        const paragraph=editor?.querySelector('[data-content-type="paragraph"]');if(!editor||!paragraph)throw new Error('NOTE_EDITOR_PARAGRAPH_MISSING');
        editor.focus();const range=document.createRange();range.selectNodeContents(paragraph);range.collapse(false);const selection=getSelection();selection.removeAllRanges();selection.addRange(range);
      })()`);
    };
    const requirePendingInput = async (): Promise<void> => {
      const pending: unknown = await window.webContents.executeJavaScript(`Boolean(document.querySelector('.notes-workspace[data-presentation="document"] .note-save-state.dirty,.notes-workspace[data-presentation="document"] .note-save-state.saving'))`);
      assert.equal(pending,true,'NOTE_EDITOR_PENDING_INPUT_REQUIRED');
    };
    if(phase==='initial') {
      await focusParagraphEnd();
      await window.webContents.insertText(marker); checkpoint('input-inserted');
      await window.webContents.executeJavaScript(`(async()=>{
        const deadline=performance.now()+20000;
        while(performance.now()<deadline){const reply=await window.researchAssistantDesktop.invoke('load_note_document',JSON.stringify({pageId:${JSON.stringify(pageId)}}));
          if(!reply.ok)throw new Error('NOTE_EDITOR_READ_FAILED');if(JSON.stringify(JSON.parse(reply.result.json).document.blocks).includes(${JSON.stringify(marker)}))return true;
          await new Promise(resolve=>setTimeout(resolve,50));}throw new Error('NOTE_EDITOR_AUTOSAVE_TIMEOUT');
      })()`); checkpoint('ordinary-save-confirmed');
      await writeFile(path.join(directory,phase+'-editor.png'),(await window.webContents.capturePage()).toPNG());
      await window.webContents.insertText(closing);
      await requirePendingInput(); checkpoint('close-request-with-pending-input');
      window.webContents.sendInputEvent({type:'keyDown',keyCode:'w',modifiers:['meta']});
      window.webContents.sendInputEvent({type:'keyUp',keyCode:'w',modifiers:['meta']});
      await window.webContents.executeJavaScript(`(async()=>{const deadline=performance.now()+15000;
        while(performance.now()<deadline){if(![...document.querySelectorAll('.bn-editor[contenteditable="true"]')].some(node=>node.getBoundingClientRect().height>0))return true;
          await new Promise(resolve=>setTimeout(resolve,30));}throw new Error('NOTE_EDITOR_CLOSE_TIMEOUT');})()`);
      assert.equal(window.isVisible(),true); checkpoint('document-closed');
    } else {
      const visible: unknown = await window.webContents.executeJavaScript(`[...document.querySelectorAll('.bn-editor[contenteditable="true"]')].find(node=>node.getBoundingClientRect().height>0)?.textContent`);
      assert.ok(typeof visible==='string' && visible.includes(marker+closing+(phase==='quit-reopen'?quitting:''))); checkpoint(phase==='reopen'?'cold-reopen-confirmed':'quit-cold-reopen-confirmed');
      await writeFile(path.join(directory,phase+'-editor.png'),(await window.webContents.capturePage()).toPNG());
      if(phase==='reopen') {
        await focusParagraphEnd();
        await window.webContents.insertText(quitting);
        await requirePendingInput(); checkpoint('quit-request-with-pending-input');
      }
    }
    await writeFile(output,JSON.stringify({status:'executed',phase,pageId,coreProcessId:(await core.ready).processId,productionEditor:true})+'\n');
  } catch(cause) {
    await writeFile(path.join(directory,phase+'-failure.png'),(await window.webContents.capturePage()).toPNG());
    await writeFile(output,JSON.stringify({status:'failed',phase,pageId,message:cause instanceof Error?cause.message:'NOTE_EDITOR_CHECK_FAILED'})+'\n');
    console.error(cause instanceof Error?cause.message:'NOTE_EDITOR_CHECK_FAILED');
  }
  await core.requestQuit();
}
