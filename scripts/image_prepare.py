"""Normalize captured PNGs locally; never resize the live browser surface."""
from PIL import Image


def prepare(request):
    source = request['path']
    target = request.get('normalize')
    if not target:
        return source
    width, height = target['width'], target['height']
    if not isinstance(width, int) or not isinstance(height, int) or min(width, height) <= 0:
        raise ValueError('INVALID_CAPTURE_SIZE')
    with Image.open(source) as image:
        # Only uniform DPI scaling is allowed, with one pixel of rounding tolerance.
        if abs(image.width / width - image.height / height) > max(1 / width, 1 / height):
            raise ValueError('CAPTURE_ASPECT_CHANGED')
        if image.size != (width, height):
            image = image.resize((width, height), Image.Resampling.LANCZOS)
        image.save(target['output'], format='PNG')
    return target['output']
