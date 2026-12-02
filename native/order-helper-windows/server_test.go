package main

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"hash/crc32"
	"image"
	"image/png"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
)

const testSession = "test-session-never-expose-to-other-origins"

func testProof(t *testing.T) []byte {
	t.Helper()
	var output bytes.Buffer
	if err := png.Encode(&output, image.NewNRGBA(image.Rect(0, 0, 2, 2))); err != nil {
		t.Fatal(err)
	}
	return output.Bytes()
}

func testPayload(t *testing.T) map[string]any {
	t.Helper()
	return map[string]any{
		"orderNo": "0005127630122073211840", "revision": 4,
		"orderText":   "订单号：0005127630122073211840\n客户：520 Bar\n备注：原文保留\n数量：6件",
		"pltFilename": "520 Bar_家👨‍👩‍👧‍👦.plt", "proof": "data:image/png;base64," + base64.StdEncoding.EncodeToString(testProof(t)),
		"plt": "IN;SP1;PU0,0;PD40,40;PU;SP0;", "stagePaste": true,
	}
}

func testJSON(t *testing.T, value any) []byte {
	t.Helper()
	data, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func testRequest(method, path string, body []byte) *http.Request {
	r := httptest.NewRequest(method, "http://127.0.0.1:47831"+path, bytes.NewReader(body))
	r.RemoteAddr = "127.0.0.1:51234"
	r.Header.Set("Origin", "https://logo-custom-studio-1129.jamesletter2013.chatgpt.site")
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("X-Logo-Studio-Session", testSession)
	return r
}

func testCopyResult(p handoffPacket) copyResult {
	status := "ready"
	if strings.TrimSpace(p.OrderText) == "" {
		status = "not-needed"
	}
	return copyResult{FileCount: 2, Files: []string{"效果确认.png", p.PLTFilename}, TextCopied: strings.TrimSpace(p.OrderText) != "", StagedPasteStatus: status}
}

func TestHealthOnlyDisclosesSessionToExactWorkbenchOrigins(t *testing.T) {
	h := newLocalCopyHandler(testSession, nil)
	for _, origin := range []string{"https://logo-custom-studio-1129.jamesletter2013.chatgpt.site", "http://127.0.0.1:8768", "http://localhost:8768"} {
		r := testRequest(http.MethodGet, "/v1/health", nil)
		r.Header.Set("Origin", origin)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != http.StatusOK || w.Header().Get("Access-Control-Allow-Origin") != origin || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("health failed for %q: %d %s", origin, w.Code, w.Body)
		}
		var health map[string]any
		if err := json.Unmarshal(w.Body.Bytes(), &health); err != nil {
			t.Fatal(err)
		}
		if health["session"] != testSession || health["name"] != "logo-studio-order-helper" || health["platform"] != "Windows" || health["protocol"] != float64(1) || health["version"] != localHelperVersion {
			t.Fatalf("incorrect health response: %#v", health)
		}
		if !reflect.DeepEqual(health["capabilities"], []any{"order-text-and-files", "logo-plt-filename", "user-staged-paste"}) {
			t.Fatalf("incorrect advertised capabilities: %#v", health["capabilities"])
		}
	}
	for _, origin := range []string{"", "null", "https://evil.example", "https://logo-custom-studio-1129.jamesletter2013.chatgpt.site.evil.example", "https://logo-custom-studio-1129.jamesletter2013.chatgpt.site/", "http://localhost:8769"} {
		r := testRequest(http.MethodGet, "/v1/health", nil)
		r.Header.Set("Origin", origin)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != http.StatusForbidden || strings.Contains(w.Body.String(), testSession) || w.Header().Get("Access-Control-Allow-Origin") != "" {
			t.Fatalf("origin %q received protected response: %d %s", origin, w.Code, w.Body)
		}
	}
}

func TestLocalHostAndRemoteAddressAreRequired(t *testing.T) {
	h := newLocalCopyHandler(testSession, nil)
	for _, modify := range []func(*http.Request){
		func(r *http.Request) { r.Host = "evil.example:47831" },
		func(r *http.Request) { r.Host = "127.0.0.1:80" },
		func(r *http.Request) { r.RemoteAddr = "192.168.1.10:12345" },
		func(r *http.Request) { r.RemoteAddr = "unknown" },
		func(r *http.Request) { r.Header.Add("Origin", "http://localhost:8768") },
	} {
		r := testRequest(http.MethodGet, "/v1/health", nil)
		modify(r)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != http.StatusForbidden || strings.Contains(w.Body.String(), testSession) {
			t.Fatalf("nonlocal request was accepted: %d %s", w.Code, w.Body)
		}
	}
	r := testRequest(http.MethodGet, "/v1/health", nil)
	r.Host = "localhost:47831"
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != http.StatusOK {
		t.Fatalf("localhost should be accepted: %d", w.Code)
	}
}

func TestPNAAndCORSPreflightDoesNotRequireOrDiscloseSession(t *testing.T) {
	h := newLocalCopyHandler(testSession, nil)
	r := testRequest(http.MethodOptions, "/v1/copy", nil)
	r.Header.Del("X-Logo-Studio-Session")
	r.Header.Set("Access-Control-Request-Method", "POST")
	r.Header.Set("Access-Control-Request-Headers", "content-type, x-logo-studio-session")
	r.Header.Set("Access-Control-Request-Private-Network", "true")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != http.StatusOK || w.Header().Get("Access-Control-Allow-Private-Network") != "true" || strings.Contains(w.Body.String(), testSession) {
		t.Fatalf("preflight failed: %d %s", w.Code, w.Body)
	}
	for _, modify := range []func(*http.Request){
		func(r *http.Request) { r.Header.Set("Access-Control-Request-Method", "DELETE") },
		func(r *http.Request) { r.Header.Set("Access-Control-Request-Headers", "authorization") },
	} {
		bad := r.Clone(r.Context())
		modify(bad)
		response := httptest.NewRecorder()
		h.ServeHTTP(response, bad)
		if response.Code != http.StatusForbidden {
			t.Fatalf("unexpected preflight was accepted: %d", response.Code)
		}
	}
}

func TestCopyPreservesLongOrderUnicodeOriginalNamePNGAndPLT(t *testing.T) {
	payload := testPayload(t)
	calls := 0
	h := newLocalCopyHandler(testSession, func(p handoffPacket) (copyResult, error) {
		calls++
		if p.OrderNo != payload["orderNo"] || p.OrderText != payload["orderText"] || p.PLTFilename != payload["pltFilename"] || p.PLT != payload["plt"] || p.Revision != 4 || !p.StagePaste || !bytes.Equal(p.ProofPNG, testProof(t)) {
			t.Fatalf("callback packet changed: %#v", p)
		}
		return testCopyResult(p), nil
	})
	w := httptest.NewRecorder()
	h.ServeHTTP(w, testRequest(http.MethodPost, "/v1/copy", testJSON(t, payload)))
	if calls != 1 || w.Code != http.StatusOK {
		t.Fatalf("copy failed: %d %s, calls=%d", w.Code, w.Body, calls)
	}
	var result map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	if result["ok"] != true || result["fileCount"] != float64(2) || result["textCopied"] != true || result["stagedPasteStatus"] != "ready" {
		t.Fatalf("copy acknowledgement incorrect: %#v", result)
	}
}

func TestUnauthorizedAndUnsupportedRequestsNeverInvokeCallback(t *testing.T) {
	calls := 0
	h := newLocalCopyHandler(testSession, func(p handoffPacket) (copyResult, error) { calls++; return testCopyResult(p), nil })
	for name, modify := range map[string]func(*http.Request){
		"missing session":        func(r *http.Request) { r.Header.Del("X-Logo-Studio-Session") },
		"wrong session":          func(r *http.Request) { r.Header.Set("X-Logo-Studio-Session", "wrong") },
		"duplicate session":      func(r *http.Request) { r.Header.Add("X-Logo-Studio-Session", testSession) },
		"non-JSON":               func(r *http.Request) { r.Header.Set("Content-Type", "text/plain") },
		"duplicate content type": func(r *http.Request) { r.Header.Add("Content-Type", "application/json") },
		"wrong endpoint":         func(r *http.Request) { r.URL.Path = "/v1/fill-wecom" },
		"wrong method":           func(r *http.Request) { r.Method = http.MethodGet },
	} {
		t.Run(name, func(t *testing.T) {
			r := testRequest(http.MethodPost, "/v1/copy", testJSON(t, testPayload(t)))
			modify(r)
			w := httptest.NewRecorder()
			h.ServeHTTP(w, r)
			if w.Code < 400 || calls != 0 {
				t.Fatalf("request reached clipboard callback: %d, calls=%d", w.Code, calls)
			}
		})
	}
}

func TestPayloadValidationRejectsUnsafeFieldsAndAmbiguousJSON(t *testing.T) {
	for name, change := range map[string]func(map[string]any){
		"missing text":        func(p map[string]any) { delete(p, "orderText") },
		"null order":          func(p map[string]any) { p["orderNo"] = nil },
		"numeric order":       func(p map[string]any) { p["orderNo"] = 123 },
		"long order":          func(p map[string]any) { p["orderNo"] = strings.Repeat("名", 201) },
		"long text":           func(p map[string]any) { p["orderText"] = strings.Repeat("a", 60001) },
		"fractional revision": func(p map[string]any) { p["revision"] = 1.5 },
		"zero revision":       func(p map[string]any) { p["revision"] = 0 },
		"unsafe JS revision":  func(p map[string]any) { p["revision"] = int64(9007199254740992) },
		"invalid HPGL":        func(p map[string]any) { p["plt"] = "PD0,0;" },
		"binary HPGL":         func(p map[string]any) { p["plt"] = "IN;\x00PD0,0;" },
		"oversized HPGL":      func(p map[string]any) { p["plt"] = "IN;" + strings.Repeat("x", maximumPLTBytes) },
		"unknown field":       func(p map[string]any) { p["path"] = "C:\\Windows\\secret" },
		"invalid stage":       func(p map[string]any) { p["stagePaste"] = "true" },
		"null stage":          func(p map[string]any) { p["stagePaste"] = nil },
	} {
		t.Run(name, func(t *testing.T) {
			payload := testPayload(t)
			change(payload)
			if _, err := parseHandoffPacket(testJSON(t, payload)); err == nil {
				t.Fatal("invalid payload accepted")
			}
		})
	}
	valid := string(testJSON(t, testPayload(t)))
	for _, raw := range []string{"[]", "null", "{", valid + valid, strings.Replace(valid, `"revision":4`, `"revision":4,"revision":5`, 1), string([]byte{'{', '"', 'x', '"', ':', '"', 0xff, '"', '}'})} {
		if _, err := parseHandoffPacket([]byte(raw)); err == nil {
			t.Fatalf("ambiguous JSON accepted: %.80s", raw)
		}
	}
	for _, invalidUnicode := range []string{`"\ud800.plt"`, `"\udfff.plt"`, `"\ud800x.plt"`, `"\ud800\u0041.plt"`} {
		bad := strings.Replace(valid, string(testJSON(t, testPayload(t)["pltFilename"])), invalidUnicode, 1)
		if _, err := parseHandoffPacket([]byte(bad)); err == nil {
			t.Fatalf("filename was silently repaired from invalid Unicode: %s", invalidUnicode)
		}
	}
	for _, validString := range []string{`"\ud83d\ude00.plt"`, `"literal \\ud800.plt"`, `"actual replacement �.plt"`} {
		if !validJSONStringUnicode([]byte(validString)) {
			t.Fatalf("valid Unicode string rejected: %s", validString)
		}
	}
}

func TestOnlyCompletePNGsWithinPixelLimitsReachClipboard(t *testing.T) {
	pngBytes := testProof(t)
	tooWide := append([]byte(nil), pngBytes...)
	binary.BigEndian.PutUint32(tooWide[16:20], 10001)
	binary.BigEndian.PutUint32(tooWide[29:33], crc32.ChecksumIEEE(tooWide[12:29]))
	tooManyPixels := append([]byte(nil), pngBytes...)
	binary.BigEndian.PutUint32(tooManyPixels[16:20], 10000)
	binary.BigEndian.PutUint32(tooManyPixels[20:24], 10000)
	binary.BigEndian.PutUint32(tooManyPixels[29:33], crc32.ChecksumIEEE(tooManyPixels[12:29]))
	for _, proof := range []string{
		"data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(pngBytes),
		"data:image/png;base64,a?==", "data:image/png;base64,", "data:image/png;base64,YQ==\n",
		"data:image/png;base64," + base64.StdEncoding.EncodeToString([]byte("not PNG")),
		"data:image/png;base64," + base64.StdEncoding.EncodeToString(pngBytes[:len(pngBytes)-1]),
		"data:image/png;base64," + base64.StdEncoding.EncodeToString(tooWide),
		"data:image/png;base64," + base64.StdEncoding.EncodeToString(tooManyPixels),
	} {
		payload := testPayload(t)
		payload["proof"] = proof
		if _, err := parseHandoffPacket(testJSON(t, payload)); err == nil {
			t.Fatalf("invalid PNG accepted: %.70s", proof)
		}
	}
}

func TestPLTNameIsPortableOriginalBasename(t *testing.T) {
	for _, name := range []string{"520 Bar.plt", "原标.v2.PLT", "_CON.plt", "COMLPT1.plt", "家👨‍👩‍👧‍👦.plt", "中文 🌈 门店.plt"} {
		if !validPLTFilename(name) {
			t.Fatalf("valid original filename rejected: %q", name)
		}
	}
	for _, name := range []string{"", ".plt", "..plt", "...plt", "../逃逸.plt", `C:\secret.plt`, `目录\原标.plt`, "file:stream.plt", "x?x.plt", "x\x00.plt", "x\n.plt", "\u202e隐藏.plt", "隐藏\u2066.plt", " leading.plt", "trailing.plt ", "logo.png", "CON.plt", "CON .plt", "con.extra.plt", "NUL.plt", "COM1.plt", "LPT9.plt", "LPT¹.plt", "CONIN$.plt", strings.Repeat("名", 55) + ".plt"} {
		if validPLTFilename(name) {
			t.Fatalf("unsafe filename accepted: %q", name)
		}
	}
}

func TestCallbackFailuresAndIncompleteAcknowledgementsNeverClaimCopySuccess(t *testing.T) {
	for name, callback := range map[string]func(handoffPacket) (copyResult, error){
		"native error": func(p handoffPacket) (copyResult, error) {
			return copyResult{}, errors.New("系统剪贴板写入失败")
		},
		"missing text": func(p handoffPacket) (copyResult, error) { r := testCopyResult(p); r.TextCopied = false; return r, nil },
		"three files":  func(p handoffPacket) (copyResult, error) { r := testCopyResult(p); r.FileCount = 3; return r, nil },
		"wrong file": func(p handoffPacket) (copyResult, error) {
			r := testCopyResult(p)
			r.Files[1] = "old.plt"
			return r, nil
		},
		"duplicate files": func(p handoffPacket) (copyResult, error) {
			r := testCopyResult(p)
			r.Files[1] = r.Files[0]
			return r, nil
		},
		"missing staging result": func(p handoffPacket) (copyResult, error) {
			r := testCopyResult(p)
			r.StagedPasteStatus = ""
			return r, nil
		},
		"unknown staging result": func(p handoffPacket) (copyResult, error) {
			r := testCopyResult(p)
			r.StagedPasteStatus = "sent"
			return r, nil
		},
	} {
		t.Run(name, func(t *testing.T) {
			w := httptest.NewRecorder()
			newLocalCopyHandler(testSession, callback).ServeHTTP(w, testRequest(http.MethodPost, "/v1/copy", testJSON(t, testPayload(t))))
			if w.Code != http.StatusUnprocessableEntity || strings.Contains(w.Body.String(), `"ok":true`) {
				t.Fatalf("incomplete native result claimed success: %d %s", w.Code, w.Body)
			}
		})
	}
}

func TestEmptyTextLegacyCopyAndNonreadyStagingStillReturnExactFiles(t *testing.T) {
	for _, staging := range []string{"ready", "permission-required", "unavailable", "not-needed"} {
		payload := testPayload(t)
		payload["orderText"] = ""
		h := newLocalCopyHandler(testSession, func(p handoffPacket) (copyResult, error) {
			r := testCopyResult(p)
			r.StagedPasteStatus = staging
			return r, nil
		})
		w := httptest.NewRecorder()
		h.ServeHTTP(w, testRequest(http.MethodPost, "/v1/copy", testJSON(t, payload)))
		if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"textCopied":false`) {
			t.Fatalf("empty-text copy failed: %d %s", w.Code, w.Body)
		}
	}
	payload := testPayload(t)
	delete(payload, "stagePaste")
	h := newLocalCopyHandler(testSession, func(p handoffPacket) (copyResult, error) {
		if p.StagePaste {
			t.Fatal("legacy copy unexpectedly requested staged paste")
		}
		r := testCopyResult(p)
		r.StagedPasteStatus = ""
		return r, nil
	})
	w := httptest.NewRecorder()
	h.ServeHTTP(w, testRequest(http.MethodPost, "/v1/copy", testJSON(t, payload)))
	if w.Code != http.StatusOK {
		t.Fatalf("legacy nonstaged copy failed: %d %s", w.Code, w.Body)
	}
}

func TestOversizedBodiesAndConcurrentRequestsCannotReachClipboardTwice(t *testing.T) {
	calls := 0
	oversized := newLocalCopyHandler(testSession, func(p handoffPacket) (copyResult, error) { calls++; return testCopyResult(p), nil })
	w := httptest.NewRecorder()
	oversized.ServeHTTP(w, testRequest(http.MethodPost, "/v1/copy", []byte(strings.Repeat(" ", maximumCopyBody+1))))
	if w.Code != http.StatusRequestEntityTooLarge || calls != 0 {
		t.Fatalf("oversized request reached callback: %d, calls=%d", w.Code, calls)
	}
	entered, release, finished := make(chan struct{}), make(chan struct{}), make(chan struct{})
	h := newLocalCopyHandler(testSession, func(p handoffPacket) (copyResult, error) { close(entered); <-release; return testCopyResult(p), nil })
	first := httptest.NewRecorder()
	requestBody := testJSON(t, testPayload(t))
	go func() {
		defer close(finished)
		h.ServeHTTP(first, testRequest(http.MethodPost, "/v1/copy", requestBody))
	}()
	<-entered
	second := httptest.NewRecorder()
	h.ServeHTTP(second, testRequest(http.MethodPost, "/v1/copy", requestBody))
	if second.Code != http.StatusServiceUnavailable {
		t.Fatalf("concurrent copy was not refused: %d", second.Code)
	}
	close(release)
	<-finished
	if first.Code != http.StatusOK {
		t.Fatalf("original request failed: %d %s", first.Code, first.Body)
	}
}
