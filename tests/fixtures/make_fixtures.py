"""Regenerates the test photos. Needs: pip install pillow piexif pillow-heif
   python tests/fixtures/make_fixtures.py
Writes tests/fixtures/* (EXIF reader cases) and tests/e2e/photos/* (a sample trip for the browser test).
le_tokyo.jpg is built by hand because piexif and Pillow both write big-endian EXIF."""
import io, os, struct
import piexif
from PIL import Image
import pillow_heif
pillow_heif.register_heif_opener()

HERE = os.path.dirname(os.path.abspath(__file__))
FIX = HERE
TRIP = os.path.join(HERE, "..", "e2e", "photos")

def rat(x):
    x = abs(x); d = int(x); m = int((x - d) * 60); s = round(((x - d) * 60 - m) * 60 * 10000)
    return ((d, 1), (m, 1), (s, 10000))

def exif(lat=None, lon=None, date="2025:12:16 10:00:00", off="+03:00"):
    z = {"0th": {piexif.ImageIFD.Make: b"Apple", piexif.ImageIFD.Model: b"iPhone Test"},
         "Exif": {piexif.ExifIFD.DateTimeOriginal: date.encode()}, "GPS": {}, "1st": {}, "thumbnail": None}
    if off: z["Exif"][piexif.ExifIFD.OffsetTimeOriginal] = off.encode()
    if lat is not None:
        z["GPS"] = {piexif.GPSIFD.GPSLatitudeRef: b"N" if lat >= 0 else b"S", piexif.GPSIFD.GPSLatitude: rat(lat),
                    piexif.GPSIFD.GPSLongitudeRef: b"E" if lon >= 0 else b"W", piexif.GPSIFD.GPSLongitude: rat(lon)}
    return piexif.dump(z)

def little_endian_tokyo():
    E = "<"
    ifd0 = 8; ifd0_len = 2 + 12 * 2 + 4
    ex = ifd0 + ifd0_len; ex_len = 2 + 12 * 2 + 4
    gps = ex + ex_len; gps_len = 2 + 12 * 4 + 4
    data = gps + gps_len
    dto_s = b"2025:12:16 08:15:00\0"; dto = data; data += len(dto_s)
    off_s = b"+09:00\0"; off = data; data += len(off_s)
    lat = data; data += 24
    lon = data
    b = bytearray(b"II" + struct.pack(E + "HI", 42, ifd0))
    entry = lambda tag, typ, cnt, val: struct.pack(E + "HHII", tag, typ, cnt, val)
    inline = lambda tag, typ, cnt, val: struct.pack(E + "HHI", tag, typ, cnt) + val.ljust(4, b"\0")
    b += struct.pack(E + "H", 2) + entry(0x8769, 4, 1, ex) + entry(0x8825, 4, 1, gps) + struct.pack(E + "I", 0)
    b += struct.pack(E + "H", 2) + entry(0x9003, 2, len(dto_s), dto) + entry(0x9011, 2, len(off_s), off) + struct.pack(E + "I", 0)
    b += struct.pack(E + "H", 4) + inline(1, 2, 2, b"N\0") + entry(2, 5, 3, lat) + inline(3, 2, 2, b"E\0") + entry(4, 5, 3, lon) + struct.pack(E + "I", 0)
    b += dto_s + off_s
    b += struct.pack(E + "6I", 35, 1, 41, 1, 2280, 100)       # 35 41 22.80
    b += struct.pack(E + "6I", 139, 1, 41, 1, 30360, 1000)    # 139 41 30.36
    jpg = io.BytesIO(); Image.new("RGB", (32, 32), (9, 99, 199)).save(jpg, "JPEG"); j = jpg.getvalue()
    app1 = b"Exif\0\0" + bytes(b)
    return j[:2] + b"\xff\xe1" + struct.pack(">H", len(app1) + 2) + app1 + j[2:]

img = Image.new("RGB", (64, 48), (200, 120, 40))
img.save(f"{FIX}/jpeg_gps_telaviv.jpg", exif=exif(32.08530, 34.78180))
img.save(f"{FIX}/jpeg_gps_newyork.jpg", exif=exif(40.71280, -74.00600, off="-05:00"))
img.save(f"{FIX}/jpeg_exif_nogps.jpg", exif=exif())
img.save(f"{FIX}/jpeg_noexif.jpg")
img.save(f"{FIX}/png_plain.png")
img.save(f"{FIX}/heic_gps_sydney.heic", exif=exif(-33.86880, 151.20930, off="+11:00"))   # libheif writes an iloc base_offset
img.save(f"{FIX}/heic_nogps.heic", exif=exif())
open(f"{FIX}/le_tokyo.jpg", "wb").write(little_endian_tokyo())

os.makedirs(TRIP, exist_ok=True)
for name, lat, lon, date, off in [
    ("01_telaviv.jpg",      32.08530, 34.78180, "2026:12:10 08:00:00", "+02:00"),
    ("02_telaviv_b.jpg",    32.08532, 34.78183, "2026:12:10 08:05:00", "+02:00"),   # same place: merges into one stop
    ("03_latrun.jpg",       31.83810, 34.98100, "2026:12:10 08:40:00", "+02:00"),
    ("04_jerusalem.jpg",    31.77670, 35.23450, "2026:12:10 09:30:00", "+02:00"),
    ("05_deadsea.jpg",      31.20030, 35.36280, "2026:12:10 12:00:00", "+02:00"),
    ("06_newyork.jpg",      40.71280, -74.00600, "2026:12:11 08:00:00", "-05:00"),  # flight: straight line
    ("07_centralpark.jpg",  40.78120, -73.96650, "2026:12:11 10:00:00", "-05:00"),
]:
    img.save(f"{TRIP}/{name}", exif=exif(lat, lon, date, off))
img.save(f"{TRIP}/08_no_location.jpg", exif=exif(date="2026:12:11 11:00:00", off="-05:00"))
