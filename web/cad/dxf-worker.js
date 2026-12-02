import {readCadDxf} from './dxf.js';

self.onmessage=async event=>{
  const {file,unit}=event.data;
  try {self.postMessage({drawing:readCadDxf(await file.text(),{unit})});}
  catch(error) {self.postMessage({error:error.message});}
};
