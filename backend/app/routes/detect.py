from fastapi import APIRouter, File, HTTPException, UploadFile
from PIL import UnidentifiedImageError

from .. import scan

router = APIRouter(tags=["detect"])


@router.post("/detect")
async def detect(file: UploadFile = File(...)):
    """カメラのプレビュー用。低解像度のフレームから用紙の四隅とピントの値を返す。"""
    import io

    import cv2
    import numpy as np
    from PIL import Image, ImageOps

    try:
        with Image.open(io.BytesIO(await file.read())) as im:
            im = ImageOps.exif_transpose(im).convert("RGB")
            img = cv2.cvtColor(np.array(im), cv2.COLOR_RGB2BGR)
    except (UnidentifiedImageError, OSError):
        raise HTTPException(415, "unsupported image")
    corners = scan.detect_corners(img)
    return {"corners": corners, "sharpness": scan.sharpness(img, corners)}
