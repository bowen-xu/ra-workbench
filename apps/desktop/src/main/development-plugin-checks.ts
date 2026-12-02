interface ManagementCheck {
  readonly sources: Readonly<Record<string, string>>;
  readonly swapSource: string;
  readonly togglePluginId: string;
  readonly swapPluginId: string;
}
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
const validId = (value: unknown): value is string => typeof value === 'string' && /^[a-z][a-z0-9_-]{0,127}$/u.test(value);

/** The acceptance owner selects the exact packages and reverse dependency order.
 * These finite probes accept identities and paths, never executable input. */
export function deactivatePluginsProbe(value: unknown): string {
  if (!record(value) || !Array.isArray(value.pluginIds) || value.pluginIds.length > 192
    || !value.pluginIds.every(validId) || new Set(value.pluginIds).size !== value.pluginIds.length) {
    throw new Error('DESKTOP_DEV_RUNTIME_PLUGIN_IDS_INVALID');
  }
  return `(async()=>{
    for(const pluginId of ${JSON.stringify(value.pluginIds)}) await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error('DESKTOP_DEV_RUNTIME_PLUGIN_DEACTIVATE_TIMEOUT:'+pluginId)),30000);
      window.dispatchEvent(new CustomEvent('research-assistant:deactivate-runtime-plugin',{detail:{pluginId,
        resolve(value){clearTimeout(timer);resolve(value);}, reject(error){clearTimeout(timer);reject(error);}
      }}));
    });
    return true;
  })()`;
}
function managementCheck(value: unknown): ManagementCheck {
  if (!record(value) || !record(value.sources) || typeof value.swapSource !== 'string' || !value.swapSource
    || !validId(value.togglePluginId) || !validId(value.swapPluginId)
    || Object.keys(value.sources).length < 1 || Object.keys(value.sources).length > 192
    || !Object.entries(value.sources).every(([id, source]) => validId(id) && typeof source === 'string' && source.length > 0)
    || !Object.hasOwn(value.sources, value.togglePluginId) || !Object.hasOwn(value.sources, value.swapPluginId)) {
    throw new Error('DESKTOP_DEV_MANAGED_PLUGIN_SOURCES_INVALID');
  }
  return {sources: value.sources as Readonly<Record<string, string>>, swapSource: value.swapSource,
    togglePluginId: value.togglePluginId, swapPluginId: value.swapPluginId};
}
export function managePluginsProbe(value: unknown): string {
  const {sources, swapSource, togglePluginId, swapPluginId} = managementCheck(value);
  return `(async()=>{
    const invoke=async(command,args)=>{const reply=await window.researchAssistantDesktop.invoke(command,JSON.stringify(args));
      if(!reply.ok)throw new Error('DESKTOP_DEV_MANAGED_PLUGIN_COMMAND_FAILED:'+command+':'+reply.error);return JSON.parse(reply.result.json);};
    const list=()=>invoke('list_managed_plugins',{}), toggleId=${JSON.stringify(togglePluginId)}, swapId=${JSON.stringify(swapPluginId)};
    const installed=[], snapshots=[], pluginId=row=>row?.package?.manifest?.id;
    let current=await list(); snapshots.push({stage:'empty',plugins:current.plugins.length});
    for(const [id,source] of Object.entries(${JSON.stringify(sources)})){const package_=await invoke('install_managed_plugin',{source,expectedRevision:current.revision});
      if(package_.manifest?.id!==id)throw new Error('DESKTOP_DEV_MANAGED_PLUGIN_ID_MISMATCH:'+id);
      installed.push({id,packageKey:package_.packageKey});current=await list();}
    snapshots.push({stage:'installed',plugins:current.plugins.map(row=>({id:pluginId(row),enabled:row.enabled,removed:row.removed,origin:row.origin}))});
    if(!current.plugins.some(row=>pluginId(row)===toggleId))throw new Error('DESKTOP_DEV_MANAGED_PLUGIN_TARGET_MISSING');
    await invoke('set_managed_plugin_enabled',{pluginId:toggleId,enabled:false,expectedRevision:current.revision});current=await list();
    const disabled=current.plugins.find(row=>pluginId(row)===toggleId);if(!disabled||disabled.enabled!==false)throw new Error('DESKTOP_DEV_MANAGED_PLUGIN_DISABLE_FAILED');
    snapshots.push({stage:'disabled',enabled:disabled.enabled});
    await invoke('set_managed_plugin_enabled',{pluginId:toggleId,enabled:true,expectedRevision:current.revision});current=await list();
    const enabled=current.plugins.find(row=>pluginId(row)===toggleId);if(!enabled||enabled.enabled!==true)throw new Error('DESKTOP_DEV_MANAGED_PLUGIN_ENABLE_FAILED');
    snapshots.push({stage:'enabled',enabled:enabled.enabled});
    const previous=current.plugins.find(row=>pluginId(row)===swapId)?.package?.packageKey;
    const source=${JSON.stringify(swapSource)};
    const swapped=await invoke('install_managed_plugin',{source,expectedRevision:current.revision});current=await list();
    if(swapped.manifest?.id!==swapId||swapped.packageKey===previous)throw new Error('DESKTOP_DEV_MANAGED_PLUGIN_SWAP_FAILED');
    snapshots.push({stage:'swapped',previous,current:swapped.packageKey});
    await invoke('uninstall_managed_plugin',{pluginId:swapId,expectedRevision:current.revision});current=await list();
    if(current.plugins.some(row=>pluginId(row)===swapId&&!row.removed))throw new Error('DESKTOP_DEV_MANAGED_PLUGIN_UNINSTALL_FAILED');
    snapshots.push({stage:'uninstalled',pluginPresent:current.plugins.some(row=>pluginId(row)===swapId)});
    const restored=await invoke('install_managed_plugin',{source,expectedRevision:current.revision});current=await list();
    if(restored.manifest?.id!==swapId)throw new Error('DESKTOP_DEV_MANAGED_PLUGIN_RESTORE_FAILED');
    await invoke('set_managed_plugin_enabled',{pluginId:swapId,enabled:true,expectedRevision:current.revision});current=await list();
    if(!current.plugins.some(row=>pluginId(row)===swapId&&row.enabled&&!row.removed))throw new Error('DESKTOP_DEV_MANAGED_PLUGIN_RESTORE_FAILED');
    snapshots.push({stage:'restored',packageKey:restored.packageKey});
    for(const id of ${JSON.stringify(Object.keys(sources))}){
      const row=current.plugins.find(item=>pluginId(item)===id);if(!row)throw new Error('DESKTOP_DEV_MANAGED_PLUGIN_RESTORE_FAILED');
      if(!row.enabled){await invoke('set_managed_plugin_enabled',{pluginId:id,enabled:true,expectedRevision:current.revision});current=await list();}
    }
    snapshots.push({stage:'activated',plugins:current.plugins.filter(row=>!row.removed&&row.enabled).map(row=>pluginId(row))});
    return {installed,snapshots};
  })()`;
}
