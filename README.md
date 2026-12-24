# Bird_X 설정 (시연용 웹앱)

안드로이드 휴대폰·태블릿과 아이폰에서 Bird_X 컨트롤러를 BLE로 연결합니다.
할 수 있는 일:
- 사용자 설정 변경
- 장치 상태 확인
- 펌웨어 업데이트(FOTA) 안내

검토서: `Docs/Demo_Web/00_Demo_Web_Review.md`
배포 주소(예정): `https://selabs-zero.github.io/Bird-X-Setting/`

## 지원 환경

| 기기 | 브라우저 | 비고 |
|---|---|---|
| 안드로이드 휴대폰·태블릿 (2021년 출시 갤럭시~최신) | **Chrome** | Android 11 이하는 위치(GPS)를 켜야 장치가 검색됩니다 |
| 아이폰·아이패드 | **Bluefy** (App Store) | Safari·Chrome은 블루투스 연결을 지원하지 않습니다 |
| 삼성 인터넷 | 지원 안 함 | Chrome으로 여세요 |

## 사용 방법

1. Chrome(아이폰은 Bluefy)으로 배포 주소를 엽니다.
   - 처음 한 번은 인터넷이 필요합니다.
   - 메뉴에서 **홈 화면에 추가**를 해 두면 인터넷이 없어도 열립니다.
2. **[장치 연결]**을 누르고 목록에서 `BirdX-xxxxxx`를 고릅니다.
3. 처음 연결할 때 휴대폰에 PIN 입력 창이 뜨면 **보드 라벨의 6자리 PIN**을 입력합니다. 한 번 입력하면 다음부터는 묻지 않습니다.
4. **대시보드**: 장치 카드에서 동작 상태, 남은 시간, 배터리를 실시간으로 봅니다. 카드를 누르면 장치 상세(센서, 소리 모듈, SD카드 등)가 나옵니다. 아래에는 확인하지 않은 알람이 최대 3건 표시됩니다.
5. **설정**: 동작 시간, 대기 시간, 볼륨 조절 방식, 앱 볼륨을 바꾸고 **[저장]**을 누릅니다.
6. **업데이트**:
   1. **[업데이트 시작]**을 누르면 보드의 Wi-Fi가 10분간 열립니다.
   2. 휴대폰을 `BirdX-OTA-xxxxxx` Wi-Fi에 연결합니다. 비밀번호는 보드 라벨에 있습니다.
   3. **[업로드 페이지 열기]**를 누르고 `.bin` 파일을 올립니다.
   4. 보드가 재부팅하면 웹앱으로 돌아와 **[다시 연결]**을 누릅니다. 바뀐 펌웨어 버전이 표시됩니다.
7. **기록**: 앱이 만든 알람(고장, 배터리 부족, 소리 모듈·SD카드 이상, 연결 끊김)과 통신 기록을 봅니다. 알람은 앱을 열어 둔 동안만 남습니다.

## 구성

| 파일 | 역할 |
|---|---|
| `index.html`, `css/style.css` | 화면 (시안 A "모던 라이트": 밝은 배경·선 중심, 버튼 48px·주요 버튼 56px, 1024px 이상 왼쪽 메뉴, 640px 이하 가로 탭) |
| `img/selabs_logo.png` | 왼쪽 아래 회사 로고 (흐리게 표시) |
| `fonts/` | Pretendard 공식 서브셋 woff2 (Regular/Bold)와 라이선스 `OFL.txt` (SIL Open Font License 1.1) |
| `js/proto.js` | BLE 통신 규약 (`tools/birdx_tool/birdx/protocol.py`와 같은 규약, 입출력 없음) |
| `js/ble.js` | Web Bluetooth 연결, GATT 작업 직렬화, PIN 입력 대기 재시도 |
| `js/app.js` | 화면 동작 |
| `sw.js`, `manifest.webmanifest`, `icons/` | 오프라인 실행(PWA)과 홈 화면 아이콘 |
| `tests/proto.test.js` | 규약 단위 시험 (기대값은 PC 도구 `protocol.py`로 생성) |

- 빌드 도구와 외부 라이브러리를 쓰지 않습니다. 정적 파일만 있으며, 구형 Chrome 호환을 위해 ES2017 문법을 씁니다.
- 처리하는 항목은 사용자 설정 4개뿐입니다: `run_s` 0x01, `idle_s` 0x02, `vol_src` 0x10, `vol_ble` 0x11. 한 번에 읽고 쓰는 프레임이 20바이트 이하라서 기본 MTU(23)에서도 동작합니다.
- **비밀값은 넣지 않습니다.** 개발 키, PIN 계산, AP 비밀번호 계산 기능이 없습니다. 개발자 기능(전체 파라미터, 출력 시험, 공장 초기화, 본딩 삭제)도 없습니다.

## 시험

```powershell
node --test tools/demo-web/tests/proto.test.js
```

PC에서 화면을 확인하려면 다음을 실행합니다. `localhost`는 보안 주소로 취급되어 Web Bluetooth가 동작합니다.

```powershell
python -m http.server 8765 --directory tools/demo-web
# Chrome: http://localhost:8765/
```

## 배포 (GitHub Pages)

원본은 이 폴더에 있습니다. 공개 저장소 `selabs-zero/Bird-X-Setting`에는 다음만 복사합니다.
- 복사 대상: `index.html`, `css/`, `js/`, `icons/`, `sw.js`, `manifest.webmanifest`, `README.md`
- 복사하지 않는 것: `tests/`

파일을 고치면 `sw.js`의 `CACHE` 이름과 `js/app.js`의 `APP_VERSION`을 함께 올려야 합니다. 그래야 휴대폰이 새 버전을 받습니다.
