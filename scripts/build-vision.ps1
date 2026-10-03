$ErrorActionPreference='Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)
$relicModule=(Resolve-Path scripts/relic-vision.py).Path
$relicTemplate=(Resolve-Path assets/relic/auto-off.png).Path
$speedOffTemplate=(Resolve-Path assets/relic/speed-off.png).Path
$speedOnTemplate=(Resolve-Path assets/relic/speed-on.png).Path
python -m PyInstaller --noconfirm --clean --onedir --name vision-worker --distpath build/vision --workpath build/pyinstaller --specpath build --collect-all rapidocr_onnxruntime --hidden-import PIL.Image --hidden-import cv2 --hidden-import numpy --exclude-module torch --exclude-module torchvision --exclude-module torchaudio --exclude-module matplotlib --exclude-module pandas --exclude-module scipy --exclude-module sklearn --exclude-module tensorflow --exclude-module IPython --exclude-module pytest --exclude-module jupyter --exclude-module sympy --add-data "$relicModule;." --add-data "$relicTemplate;assets/relic" --add-data "$speedOffTemplate;assets/relic" --add-data "$speedOnTemplate;assets/relic" scripts/vision-worker.py
if($LASTEXITCODE -ne 0){exit $LASTEXITCODE}
