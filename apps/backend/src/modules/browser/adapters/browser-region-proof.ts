/** 凭据只绑定当前真实节点。任何再次操作、内容变化或节点替换都会失效，不能靠城市后缀放宽验证。 */
export const RegionSelectionProofScript = `
  const invalidateRegionProof = element => {
    const state = window.__averyRegionProofs?.nodes.get(element);
    state?.observer.disconnect();
    window.__averyRegionProofs?.nodes.delete(element);
  };
  const issueRegionProof = (element,path,retainedValue) => {
    const regionProofState = window.__averyRegionProofs ||= {nodes:new WeakMap(),listening:false};
    if (!regionProofState.listening) {
      regionProofState.listening = true;
      const invalidate = event => {for (const element of event.composedPath()) if (element instanceof Element) invalidateRegionProof(element);};
      for (const name of ['pointerdown','mousedown','click','keydown','input','change']) document.addEventListener(name,invalidate,true);
    }
    invalidateRegionProof(element);
    const proof = {kind:'region_path',token:crypto.randomUUID(),path,retainedValue};
    const observer = new MutationObserver(() => invalidateRegionProof(element));
    observer.observe(element,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['value','data-value','data-id','title']});
    regionProofState.nodes.set(element,{proof,observer});
    return proof;
  };
  const regionSelectionProofOf = (element,value) => {
    const state = window.__averyRegionProofs?.nodes.get(element);
    if (!state) return undefined;
    if (!element.isConnected || state.observer.takeRecords().length || state.proof.retainedValue !== value) {
      invalidateRegionProof(element); return undefined;
    }
    return state.proof;
  };
`;
