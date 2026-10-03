"""Persistent local OCR worker. JSON lines in/out, no agent or remote API."""
import json
import sys
from image_prepare import prepare

engine = None
for line in sys.stdin:
    try:
        request = json.loads(line)
        file = prepare(request)
        if request.get('skipOcr'):
            print(json.dumps({'items': []}), flush=True)
            continue
        if engine is None:
            from rapidocr_onnxruntime import RapidOCR
            engine = RapidOCR()
        result, _ = engine(file)
        print(json.dumps({'items': [
            {'box': box, 'text': text, 'confidence': float(confidence)}
            for box, text, confidence in (result or [])
        ]}, ensure_ascii=True), flush=True)
    except Exception as error:
        print(json.dumps({'error': str(error)}, ensure_ascii=True), flush=True)
