import sys,json,os,importlib.util
from image_prepare import prepare
engine=None
if '--vision' in sys.argv:
    spec=importlib.util.spec_from_file_location('vision',os.path.join(os.path.dirname(__file__),'relic-vision.py'))
    vision=importlib.util.module_from_spec(spec);spec.loader.exec_module(vision)
for line in sys.stdin:
    try:
        request=json.loads(line)
        file=prepare(request)
        if request.get('skipOcr'): result=[]
        elif '--vision' in sys.argv: result=vision.compare(request) if request.get('compare') else vision.analyze(file)
        else:
            if engine is None:
                from rapidocr_onnxruntime import RapidOCR
                engine=RapidOCR()
            data,_=engine(file)
            result=[{'box':box,'text':text,'confidence':float(score)} for box,text,score in (data or [])]
        print(json.dumps({'items':result}),flush=True)
    except Exception as e: print(json.dumps({'error':str(e)}),flush=True)
