import {traceRaster} from './trace-core.js';
self.onmessage = ({data}) => {
  try {
    const trace = traceRaster({width:data.width,height:data.height,data:new Uint8ClampedArray(data.pixels)},data.options);
    self.postMessage({id:data.id,trace});
  } catch (error) { self.postMessage({id:data.id,error:error.message || '轮廓提取失败'}); }
};
