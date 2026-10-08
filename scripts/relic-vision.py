import json, sys, os
import cv2
import numpy as np
from PIL import Image

def compare(request):
    with Image.open(request['path']) as a, Image.open(request['compare']) as b:
        if a.size != b.size:
            return {'unchanged': False}
        a, b = a.convert('RGB'), b.convert('RGB')
        def similar(x, y):
            delta = np.abs(np.asarray(x, dtype=np.int16) - np.asarray(y, dtype=np.int16))
            return float(delta.mean()) < 3 and float((delta.max(axis=2) > 20).mean()) < .01
        if not similar(a.resize((320,180)), b.resize((320,180))):
            return {'unchanged': False}
        for point in request['points']:
            x, y = point['x'], point['y']
            box = (max(0,int(x-90)),max(0,int(y-24)),min(a.width,int(x+90)),min(a.height,int(y+24)))
            if not similar(a.crop(box), b.crop(box)):
                return {'unchanged': False}
        return {'unchanged': True}

def analyze(file):
    # The cloud stream is letterboxed 16:9. Inspect the auto icon, not scene colors.
    im = Image.open(file).convert('RGB')
    w, h = im.size
    s = min(w / 1264, h / 709)
    left, top = (w - 1264*s)/2, (h - 709*s)/2
    crop = im.crop((int(left+1147*s), int(top+24*s), int(left+1174*s), int(top+39*s))).resize((27,15))
    pixels = np.array(crop).astype(int)
    gold = int(((pixels[:,:,0]>170)&(pixels[:,:,1]>135)&(pixels[:,:,0]-pixels[:,:,2]>55)&(pixels[:,:,1]-pixels[:,:,2]>30)).sum())
    roi = im.crop((int(left+1138*s),int(top+18*s),int(left+1183*s),int(top+46*s))).resize((45,28))
    base = getattr(sys, '_MEIPASS', os.path.dirname(os.path.dirname(__file__)))
    template = cv2.imread(os.path.join(base,'assets/relic/auto-off.png'),0)
    score = float(cv2.matchTemplate(cv2.cvtColor(np.array(roi),cv2.COLOR_RGB2GRAY),template,cv2.TM_CCOEFF_NORMED).max())
    speed_roi = im.crop((int(left+1071*s),int(top+18*s),int(left+1116*s),int(top+46*s))).resize((45,28))
    speed_template = cv2.imread(os.path.join(base,'assets/relic/speed-off.png'),0)
    speed_score = float(cv2.matchTemplate(cv2.cvtColor(np.array(speed_roi),cv2.COLOR_RGB2GRAY),speed_template,cv2.TM_CCOEFF_NORMED).max())
    speed_pixels = np.array(im.crop((int(left+1080*s),int(top+24*s),int(left+1107*s),int(top+39*s))).resize((27,15))).astype(int)
    speed_gold = int(((speed_pixels[:,:,0]>170)&(speed_pixels[:,:,1]>135)&(speed_pixels[:,:,0]-speed_pixels[:,:,2]>55)&(speed_pixels[:,:,1]-speed_pixels[:,:,2]>30)).sum())
    speed_on_template = cv2.imread(os.path.join(base,'assets/relic/speed-on.png'),0)
    speed_on_score = float(cv2.matchTemplate(cv2.cvtColor(np.array(speed_roi),cv2.COLOR_RGB2GRAY),speed_on_template,cv2.TM_CCOEFF_NORMED).max())
    speed = 'on' if speed_on_score >= .8 and speed_on_score > speed_score + .05 else 'off' if speed_score >= .8 and speed_score > speed_on_score + .05 else 'unknown'
    activity_gifts = []
    a = min(w/1440, h/810)
    ax, ay = (w-1440*a)/2, (h-810*a)/2
    for value, x in [(100,479),(200,661),(300,844),(400,1026),(500,1209)]:
        badge = np.array(im.crop((int(ax+(x+6)*a),int(ay+207*a),int(ax+(x+26)*a),int(ay+231*a)))).astype(int)
        # Claimed orange checkmarks also satisfy a simple red/green ratio.
        # The notification badge is saturated red with low green, not orange.
        red = int(((badge[:,:,0]>160)&(badge[:,:,1]<110)&(badge[:,:,0]-badge[:,:,1]>90)&(badge[:,:,0]>badge[:,:,2]*1.5)).sum())
        activity_gifts.append({'value':value,'claimable':red>35*a*a})
    return {'activityGifts':activity_gifts,'speed':speed,'speedTarget':{'x':left+1093*s,'y':top+31*s},'speedGoldPixels':speed_gold,'speedTemplateScore':speed_score,'speedOnTemplateScore':speed_on_score,'auto': 'on' if gold >= 45 and score >= .45 else 'off' if gold < 45 and score >= .8 else 'unknown', 'goldPixels': gold, 'offTemplateScore':score,
      'autoTarget': {'x':left+1160*s,'y':top+31*s}, 'calibration':'16:9-icon-v2'}

if __name__ == "__main__":
    if len(sys.argv)>1:
        print(json.dumps(analyze(sys.argv[1])))
    else:
        for line in sys.stdin:
            try:
                request=json.loads(line)
                print(json.dumps({"items":compare(request) if request.get('compare') else analyze(request['path'])}),flush=True)
            except Exception as error:
                print(json.dumps({"error":str(error)}),flush=True)
