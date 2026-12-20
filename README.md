# Video Downloader & Compressor

เว็บแอปสำหรับวางลิงก์วิดีโอ (Facebook, YouTube, TikTok, Instagram, X หรือ `.mp4` ตรง) เพื่อดาวน์โหลดและบีบอัดไฟล์ให้เล็กลงด้วย **FastAPI + yt-dlp + ffmpeg** พร้อมโหมดสำรอง **วาง HTML Page Source** สำหรับคลิป Facebook ที่ต้องใช้สิทธิ์การเข้าถึง

## Requirements / ความต้องการระบบ
- Python 3.10+
- `ffmpeg` และ `ffprobe` (พร้อม `libx264` และ `aac`)
- แพ็กเกจ Python ใน `requirements.txt` (`fastapi`, `uvicorn`, `yt-dlp`)

## Installation / การติดตั้ง
```bash
# Ubuntu / Debian
sudo apt-get update && sudo apt-get install -y ffmpeg

# macOS (Homebrew)
brew install ffmpeg

# ติดตั้ง Python dependencies
pip install -r requirements.txt
```

## Run / วิธีใช้งาน
```bash
chmod +x start.sh
./start.sh
```
จากนั้นเปิดเบราว์เซอร์ที่ `http://localhost:8000`

## Features / ฟีเจอร์หลัก
- **รองรับหลายแพลตฟอร์ม:** Facebook, YouTube, TikTok, Instagram, X และลิงก์ `.mp4` โดยตรง
- **โหมดสำรอง Facebook Page Source:** ดึงลิงก์ HD / SD `.mp4` จาก HTML Page Source แล้วเลือกส่งเข้าเครื่องมือบีบอัดได้ทันที
- **บีบอัด 3 โหมด:**
  - **Preset อัตโนมัติ:** ชัด (`720p`), สมดุล (`480p`), ไฟล์เล็กสุด (`360p`)
  - **กำหนดขนาดเป้าหมาย (MB):** ใช้ `libx264` 2-pass encoding คุมบิตเรตให้ได้ขนาดใกล้เคียงที่ต้องการ (เช่น 8 MB, 15 MB, 25 MB, 50 MB)
  - **ต้นฉบับ (MP4):** ดาวน์โหลดและรวมไฟล์แบบเร็วโดยไม่เข้ารหัสซ้ำ
- **พรีวิวและเปรียบเทียบขนาด:** แสดงขนาดก่อน/หลัง, เปอร์เซ็นต์ที่ลดลง, ความละเอียด, เล่นตัวอย่างในหน้าเว็บ และดาวน์โหลดเป็นไฟล์ `.mp4`
- **ความปลอดภัย:** ป้องกัน SSRF โดยบล็อก IP ภายใน/loopback และลบไฟล์ชั่วคราวอัตโนมัติหลังผ่านไป 30 นาที
