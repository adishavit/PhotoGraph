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

def exif(lat=None, lon=None, date="2025:12:16 10:00:00", off="+03:00", alt=None):
    z = {"0th": {piexif.ImageIFD.Make: b"Apple", piexif.ImageIFD.Model: b"iPhone Test"},
         "Exif": {piexif.ExifIFD.DateTimeOriginal: date.encode()}, "GPS": {}, "1st": {}, "thumbnail": None}
    if off: z["Exif"][piexif.ExifIFD.OffsetTimeOriginal] = off.encode()
    if lat is not None:
        z["GPS"] = {piexif.GPSIFD.GPSLatitudeRef: b"N" if lat >= 0 else b"S", piexif.GPSIFD.GPSLatitude: rat(lat),
                    piexif.GPSIFD.GPSLongitudeRef: b"E" if lon >= 0 else b"W", piexif.GPSIFD.GPSLongitude: rat(lon)}
        if alt is not None:
            z["GPS"][piexif.GPSIFD.GPSAltitudeRef] = 1 if alt < 0 else 0
            z["GPS"][piexif.GPSIFD.GPSAltitude] = (round(abs(alt) * 100), 100)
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
img.save(f"{FIX}/jpeg_gps_inflight.jpg", exif=exif(47.10000, 4.20000, alt=10668.4))   # from a plane window
img.save(f"{FIX}/jpeg_gps_deadsea.jpg", exif=exif(31.50000, 35.48000, alt=-430))      # below sea level

os.makedirs(TRIP, exist_ok=True)
for f in os.listdir(TRIP):
    if f.endswith(".jpg"): os.remove(os.path.join(TRIP, f))
from PIL import ImageDraw, ImageFont

def picture(label, hue):
    """A 480x360 picture with a colour gradient and its label, so thumbnails are recognisable."""
    im = Image.new("RGB", (480, 360))
    px = im.load()
    for y in range(360):
        for x in range(480):
            px[x, y] = ((hue * 37 + x // 3) % 256, (hue * 91 + y // 2) % 256, (hue * 53 + (x + y) // 5) % 256)
    d = ImageDraw.Draw(im)
    font = ImageFont.load_default(size=44)
    d.rectangle([0, 270, 480, 360], fill=(0, 0, 0))
    d.text((20, 290), label, fill=(255, 255, 255), font=font)
    return im

# A three-day sample trip. Day 1 ends with a photo at 01:30 (still day 1: days run 04:00-04:00) at the hotel where
# day 2 starts (a "same" gap, and the night); day 3 starts after a flight (a straight jump).
TRIP_PHOTOS = [
    ("01_telaviv.jpg",       "Tel Aviv",      32.08530, 34.78180, "2026:12:10 08:00:00", "+02:00"),
    ("02_telaviv_b.jpg",     "Tel Aviv 2",    32.08532, 34.78183, "2026:12:10 08:05:00", "+02:00"),   # merges into one stop
    ("03_latrun.jpg",        "Latrun",        31.83810, 34.98100, "2026:12:10 08:40:00", "+02:00"),
    ("04_westernwall.jpg",   "Western Wall",  31.77670, 35.23450, "2026:12:10 09:30:00", "+02:00"),
    ("05_westernwall_b.jpg", "Western Wall 2", 31.77672, 35.23452, "2026:12:10 10:45:00", "+02:00"),
    ("06_einbokek.jpg",      "Ein Bokek",     31.20030, 35.36280, "2026:12:10 17:00:00", "+02:00"),
    ("07_einbokek_night.jpg", "Night swim",   31.20031, 35.36281, "2026:12:11 01:30:00", "+02:00"),
    ("08_einbokek_morning.jpg", "Morning",    31.20030, 35.36279, "2026:12:11 07:30:00", "+02:00"),
    ("09_masada.jpg",        "Masada",        31.31560, 35.35360, "2026:12:11 09:00:00", "+02:00"),
    ("10_eingedi.jpg",       "Ein Gedi",      31.46140, 35.38750, "2026:12:11 13:00:00", "+02:00"),
    ("11_brooklynbridge.jpg", "Brooklyn Br.", 40.70610, -73.99690, "2026:12:12 10:00:00", "-05:00"),  # after a flight
    ("12_centralpark.jpg",   "Central Park",  40.78120, -73.96650, "2026:12:12 14:00:00", "-05:00"),
]
for k, (name, label, lat, lon, date, off) in enumerate(TRIP_PHOTOS):
    picture(label, k).save(f"{TRIP}/{name}", exif=exif(lat, lon, date, off), quality=80)
picture("No location", 99).save(f"{TRIP}/13_no_location.jpg", exif=exif(date="2026:12:12 15:00:00", off="-05:00"), quality=80)
