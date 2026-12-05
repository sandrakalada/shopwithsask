# Thumbnail framing

Product cards zoom the main photo onto the product (theme snippet `sask-thumb-focus`, CSS in `sask-polish`).
The framing is per product, in metafield `custom.thumb_focus` = "x% y% zoom".

How it is worked out (`focus.py`):
- Face detector: OpenCV YuNet (`face_detection_yunet_2023mar.onnx` from huggingface.co/opencv/face_detection_yunet), saved as `models/y2.onnx`.
- Input `prods.json`: `[{id, title, t: product_type, u: image_url}]`. Images go in `img/{id}.jpg` (600 px wide).
- Tops, Jackets, Vests: from just above the eyes to 4 face-heights below the chin. Bottoms: from 1.6 face-heights below the chin to the bottom (zoom at most 1.6). Dresses and sets: whole figure. Zoom 1.1 to 1.9; below 1.1 nothing is set.
- Accessories and Bags: no automatic framing (product shots are already close). For model shots of jewelry set it by hand, e.g. earrings "50% 38% 1.45", necklaces "50% 80% 1.6".
- `preview.py Types N out.jpg` draws before/after cards to check before writing the metafields.
