#!/usr/bin/env python3
"""Generate Nafitha's built-in sample images.

Every sample is a SYNTHETIC PHANTOM drawn from simple geometric shapes.
None of it comes from a real patient, so it can be shipped and shared freely.

Requirements: numpy, pillow, pydicom   (pip install numpy pillow pydicom)
Run from the project root:   python3 tools/make_samples.py
Output goes to samples/ (overwrites existing files).
"""
import json
import os
from datetime import date

import numpy as np
from PIL import Image
from pydicom.dataset import Dataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian, generate_uid, CTImageStorage, SecondaryCaptureImageStorage

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "samples")
RNG = np.random.default_rng(7)  # fixed seed: regenerating gives identical files


def ellipsoid(shape, spacing, center, radii):
    """Boolean mask of an axis-aligned ellipsoid. All lengths in mm.
    shape = (slices, rows, cols); spacing = (z, y, x)."""
    z, y, x = np.indices(shape, dtype=np.float32)
    z = z * spacing[0] - center[0]
    y = y * spacing[1] - center[1]
    x = x * spacing[2] - center[2]
    return (x / radii[2]) ** 2 + (y / radii[1]) ** 2 + (z / radii[0]) ** 2 <= 1.0


def write_ct_series(folder, hu, spacing, thickness, description, body_part, windows):
    """Write a stack of axial CT slices (patient coordinates: +x = patient left,
    +y = posterior, +z = head), one file per slice."""
    os.makedirs(folder, exist_ok=True)
    for f in os.listdir(folder):
        if f.endswith(".dcm"):
            os.remove(os.path.join(folder, f))
    study_uid, series_uid, frame_uid = generate_uid(), generate_uid(), generate_uid()
    n, rows, cols = hu.shape
    stored = np.clip(hu + 1024, -32768, 32767).astype(np.int16)
    today = date.today().strftime("%Y%m%d")
    for i in range(n):
        meta = FileMetaDataset()
        meta.MediaStorageSOPClassUID = CTImageStorage
        meta.MediaStorageSOPInstanceUID = generate_uid()
        meta.TransferSyntaxUID = ExplicitVRLittleEndian
        ds = Dataset()
        ds.file_meta = meta
        ds.SOPClassUID = CTImageStorage
        ds.SOPInstanceUID = meta.MediaStorageSOPInstanceUID
        ds.StudyInstanceUID, ds.SeriesInstanceUID, ds.FrameOfReferenceUID = study_uid, series_uid, frame_uid
        ds.Modality = "CT"
        ds.PatientName = "PHANTOM^SYNTHETIC"
        ds.PatientID = "NAFITHA-DEMO"
        ds.StudyDate = ds.SeriesDate = today
        ds.StudyDescription = "Nafitha synthetic phantom (not patient data)"
        ds.SeriesDescription = description
        ds.BodyPartExamined = body_part
        ds.SeriesNumber = 1
        ds.InstanceNumber = i + 1
        ds.ImageType = ["DERIVED", "SECONDARY", "AXIAL"]
        ds.PatientPosition = "HFS"
        ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
        # Slice 1 is the most inferior (feet side); z grows toward the head.
        z = i * spacing[0]
        ds.ImagePositionPatient = [-(cols - 1) * spacing[2] / 2, -(rows - 1) * spacing[1] / 2, z]
        ds.SliceLocation = z
        ds.SliceThickness = thickness
        ds.PixelSpacing = [spacing[1], spacing[2]]
        ds.Rows, ds.Columns = rows, cols
        ds.SamplesPerPixel = 1
        ds.PhotometricInterpretation = "MONOCHROME2"
        ds.BitsAllocated, ds.BitsStored, ds.HighBit = 16, 16, 15
        ds.PixelRepresentation = 1
        ds.RescaleIntercept, ds.RescaleSlope, ds.RescaleType = -1024, 1, "HU"
        ds.WindowCenter = [w[0] for w in windows]
        ds.WindowWidth = [w[1] for w in windows]
        ds.PixelData = stored[i].tobytes()
        ds.save_as(os.path.join(folder, f"slice-{i + 1:03d}.dcm"), enforce_file_format=True)
    return n


def head_phantom():
    n, rows, cols = 24, 256, 256
    sp = (5.0, 0.9, 0.9)  # z, y, x in mm
    shape = (n, rows, cols)
    cy, cx = (rows - 1) * sp[1] / 2, (cols - 1) * sp[2] / 2
    cz = 11.5 * sp[0]
    hu = np.full(shape, -1000.0, dtype=np.float32)
    head = ellipsoid(shape, sp, (cz, cy + 4, cx), (75, 98, 78))
    skull_in = ellipsoid(shape, sp, (cz, cy + 4, cx), (70, 91, 71))
    hu[head] = 30            # scalp / soft tissue
    hu[head & ~skull_in] = 30
    skull = ellipsoid(shape, sp, (cz, cy + 4, cx), (73, 95, 75)) & ~skull_in
    hu[skull] = 1100         # cortical bone
    brain = skull_in
    hu[brain] = 32           # white matter-ish
    cortex = brain & ~ellipsoid(shape, sp, (cz, cy + 4, cx), (64, 84, 64))
    hu[cortex] = 40          # grey matter rim
    # Lateral ventricles: two small ellipsoids either side of midline
    for side in (-1, 1):
        v = ellipsoid(shape, sp, (cz + 10, cy - 2, cx + side * 9), (22, 30, 6))
        hu[v] = 8
    hu[ellipsoid(shape, sp, (cz + 8, cy + 30, cx), (8, 6, 3))] = 8          # third-ventricle-like
    # Orbits in the lower slices (anterior = smaller y)
    for side in (-1, 1):
        globe = ellipsoid(shape, sp, (cz - 38, cy - 78, cx + side * 32), (12, 12, 12))
        hu[globe] = 12
        lens = ellipsoid(shape, sp, (cz - 38, cy - 89, cx + side * 32), (3, 2, 4))
        hu[lens] = 90
    # Air sinus in the lower slices
    hu[ellipsoid(shape, sp, (cz - 48, cy - 70, cx), (8, 10, 14))] = -900
    # Orientation bead: a small dense marker taped to the patient's LEFT side
    # (+x in patient coordinates). It must appear on the RIGHT of the screen.
    hu[ellipsoid(shape, sp, (cz + 5, cy, cx + 82), (6, 3, 3))] = 2500
    hu += RNG.normal(0, 4, shape).astype(np.float32)
    return hu, sp


def chest_phantom():
    n, rows, cols = 20, 256, 256
    sp = (8.0, 1.4, 1.4)
    shape = (n, rows, cols)
    cy, cx = (rows - 1) * sp[1] / 2, (cols - 1) * sp[2] / 2
    cz = 9.5 * sp[0]
    hu = np.full(shape, -1000.0, dtype=np.float32)
    body = ellipsoid(shape, sp, (cz, cy, cx), (400, 115, 165))
    hu[body] = -100          # subcutaneous fat
    muscle = ellipsoid(shape, sp, (cz, cy, cx), (400, 105, 155))
    hu[muscle] = 45
    for side in (-1, 1):     # lungs
        lung = ellipsoid(shape, sp, (cz + 10, cy - 5, cx + side * 62), (85, 78, 52))
        hu[lung] = -850
        # vessels: a few small dense dots inside each lung
        for k in range(14):
            vy = cy - 5 + RNG.uniform(-55, 55)
            vx = cx + side * 62 + RNG.uniform(-35, 35)
            vz = cz + 10 + RNG.uniform(-60, 60)
            v = ellipsoid(shape, sp, (vz, vy, vx), (30, 2.2, 2.2)) & lung
            hu[v] = 40
    # Heart sits toward the patient's LEFT (+x): appears on the screen's right.
    heart = ellipsoid(shape, sp, (cz - 25, cy - 10, cx + 22), (55, 48, 55))
    hu[heart] = 40
    hu[ellipsoid(shape, sp, (cz + 20, cy + 15, cx + 8), (120, 13, 13))] = 45     # aorta
    # Spine: vertebral body + cortical shell, posterior midline
    hu[ellipsoid(shape, sp, (cz, cy + 75, cx), (400, 17, 19))] = 700
    hu[ellipsoid(shape, sp, (cz, cy + 75, cx), (400, 14, 16))] = 250
    hu[ellipsoid(shape, sp, (cz, cy + 75, cx), (400, 4, 4))] = 10                # spinal canal
    # Ribs: thin elliptic shells, interrupted
    ribs = ellipsoid(shape, sp, (cz, cy, cx), (400, 104, 152)) & ~ellipsoid(shape, sp, (cz, cy, cx), (400, 98, 146))
    z_idx = np.indices(shape)[0]
    ribs &= (z_idx % 3) != 0
    y_idx = np.indices(shape)[1]
    ribs &= np.abs(y_idx * sp[1] - cy) > 25
    hu[ribs] = 650
    # Sternum
    hu[ellipsoid(shape, sp, (cz, cy - 108, cx), (400, 5, 14))] = 500
    # Scanner table below the patient
    table_y = int((cy + 128) / sp[1])
    hu[:, table_y:table_y + 3, 20:cols - 20] = 300
    hu += RNG.normal(0, 8, shape).astype(np.float32)
    return hu, sp


def contrast_detail_png(path):
    """8-bit greyscale test card: a 16-step wedge, a smooth ramp, and rows of
    faint circles whose contrast shrinks left to right. Good for practising
    brightness/contrast (window/level) on an ordinary image file."""
    size = 512
    img = np.full((size, size), 110, dtype=np.float32)
    for s in range(16):  # step wedge
        img[24:96, 16 + s * 30:16 + (s + 1) * 30] = round(s * 255 / 15)
    img[112:144, 16:496] = np.linspace(0, 255, 480)[None, :]  # smooth ramp
    yy, xx = np.mgrid[0:size, 0:size]
    contrasts = [24, 16, 10, 6, 4, 2]
    radii = [18, 13, 9, 6, 4]
    for ci, c in enumerate(contrasts):
        for ri, r in enumerate(radii):
            cy_, cx_ = 200 + ri * 62, 50 + ci * 82
            img[(yy - cy_) ** 2 + (xx - cx_) ** 2 <= r * r] = 110 + c
    img += RNG.normal(0, 1.2, img.shape)
    Image.fromarray(np.clip(np.round(img), 0, 255).astype(np.uint8), "L").save(path, optimize=True)


def make_thumbs():
    """Small preview images for the sample buttons (assets/thumbs)."""
    import pydicom
    out = os.path.join(ROOT, "..", "assets", "thumbs")
    os.makedirs(out, exist_ok=True)
    for name, path, c, w in [("head", "head-phantom/slice-013.dcm", 40, 80),
                             ("chest", "chest-phantom/slice-010.dcm", -600, 1500)]:
        a = pydicom.dcmread(os.path.join(ROOT, path)).pixel_array * 1.0 - 1024
        v = np.clip((a - (c - w / 2)) / w * 255, 0, 255).astype(np.uint8)
        Image.fromarray(v).resize((128, 128), Image.LANCZOS).save(os.path.join(out, f"{name}.png"), optimize=True)
    card = Image.open(os.path.join(ROOT, "contrast-card.png"))
    arr = np.asarray(card, dtype=np.float32)
    arr = np.clip((arr - 100) / 40 * 255, 0, 255).astype(np.uint8)  # narrow window shows the faint circles
    Image.fromarray(arr).resize((128, 128), Image.LANCZOS).save(os.path.join(out, "card.png"), optimize=True)


def main():
    os.makedirs(ROOT, exist_ok=True)
    hu, sp = head_phantom()
    n_head = write_ct_series(os.path.join(ROOT, "head-phantom"), hu, sp, 5.0,
                             "Synthetic head phantom", "HEAD", [(40, 80), (600, 2800)])
    hu, sp = chest_phantom()
    n_chest = write_ct_series(os.path.join(ROOT, "chest-phantom"), hu, sp, 8.0,
                              "Synthetic chest phantom", "CHEST", [(40, 400), (-600, 1500)])
    contrast_detail_png(os.path.join(ROOT, "contrast-card.png"))
    manifest = [
        {"id": "head", "kind": "dicom", "folder": "head-phantom", "count": n_head,
         "files": [f"slice-{i + 1:03d}.dcm" for i in range(n_head)]},
        {"id": "chest", "kind": "dicom", "folder": "chest-phantom", "count": n_chest,
         "files": [f"slice-{i + 1:03d}.dcm" for i in range(n_chest)]},
        {"id": "card", "kind": "image", "files": ["contrast-card.png"], "count": 1},
    ]
    with open(os.path.join(ROOT, "manifest.json"), "w") as fh:
        json.dump(manifest, fh, indent=2)
    make_thumbs()
    print(f"head: {n_head} slices, chest: {n_chest} slices, card: 1 png")


if __name__ == "__main__":
    main()
