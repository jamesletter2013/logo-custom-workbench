package main

import (
	"bytes"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image/png"
	"io"
	"mime"
	"net"
	"net/http"
	"strings"
	"sync/atomic"
	"time"
	"unicode"
	"unicode/utf8"
)

const (
	localCopyAddress   = "127.0.0.1:47831"
	localHelperVersion = "1.0.1"
	maximumCopyBody    = 24 * 1024 * 1024
	maximumProofPNG    = 18 * 1024 * 1024
	maximumPLTBytes    = 8 * 1024 * 1024
)

// The callback receives validated data, never a caller-supplied filesystem path.
// OrderText and PLTFilename retain their original Unicode contents.
type handoffPacket struct {
	OrderNo     string
	Revision    int
	OrderText   string
	PLTFilename string
	ProofPNG    []byte
	PLT         string
	StagePaste  bool
}

type copyResult struct {
	FileCount         int      `json:"fileCount"`
	Files             []string `json:"files"`
	TextCopied        bool     `json:"textCopied"`
	StagedPasteStatus string   `json:"stagedPasteStatus,omitempty"`
}

type localCopyHandler struct {
	session string
	copy    func(handoffPacket) (copyResult, error)
	busy    atomic.Bool
}

// serveLocalCopy exposes only the fixed loopback service used by the workbench.
func serveLocalCopy(copyFn func(handoffPacket) (copyResult, error)) error {
	if copyFn == nil {
		return errors.New("缺少剪贴板处理程序")
	}
	var token [32]byte
	if _, err := rand.Read(token[:]); err != nil {
		return fmt.Errorf("无法创建本机会话: %w", err)
	}
	listener, err := net.Listen("tcp4", localCopyAddress)
	if err != nil {
		return err
	}
	server := &http.Server{
		Handler:           newLocalCopyHandler(hex.EncodeToString(token[:]), copyFn),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       30 * time.Second,
		MaxHeaderBytes:    16 * 1024,
	}
	return server.Serve(listener)
}

func newLocalCopyHandler(session string, copyFn func(handoffPacket) (copyResult, error)) http.Handler {
	return &localCopyHandler{session: session, copy: copyFn}
}

func allowedLocalOrigin(origin string) bool {
	switch origin {
	case "https://logo-custom-studio-1129.jamesletter2013.chatgpt.site", "http://127.0.0.1:8768", "http://localhost:8768":
		return true
	default:
		return false
	}
}

func localRequest(r *http.Request) bool {
	if r.Host != "127.0.0.1:47831" && r.Host != "localhost:47831" {
		return false
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	return err == nil && net.ParseIP(host) != nil && net.ParseIP(host).IsLoopback()
}

func writeLocalJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func localError(w http.ResponseWriter, status int, message string) {
	writeLocalJSON(w, status, map[string]string{"error": message})
}

func (h *localCopyHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	origins := r.Header.Values("Origin")
	if !localRequest(r) || len(origins) != 1 || !allowedLocalOrigin(origins[0]) {
		localError(w, http.StatusForbidden, "只允许定制工作台连接本机助手")
		return
	}
	w.Header().Set("Access-Control-Allow-Origin", origins[0])
	w.Header().Set("Vary", "Origin")
	w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
	w.Header().Set("Access-Control-Allow-Headers", "Content-Type, X-Logo-Studio-Session")
	w.Header().Set("Access-Control-Allow-Private-Network", "true")
	if r.URL.Path != "/v1/health" && r.URL.Path != "/v1/copy" {
		localError(w, http.StatusNotFound, "接口不存在")
		return
	}
	if r.Method == http.MethodOptions {
		expected := http.MethodPost
		if r.URL.Path == "/v1/health" {
			expected = http.MethodGet
		}
		if r.Header.Get("Access-Control-Request-Method") != expected {
			localError(w, http.StatusForbidden, "预检请求方法无效")
			return
		}
		for _, name := range strings.Split(r.Header.Get("Access-Control-Request-Headers"), ",") {
			name = strings.ToLower(strings.TrimSpace(name))
			if name != "" && name != "content-type" && name != "x-logo-studio-session" {
				localError(w, http.StatusForbidden, "预检请求头无效")
				return
			}
		}
		writeLocalJSON(w, http.StatusOK, map[string]bool{"ok": true})
		return
	}
	if r.URL.Path == "/v1/health" && r.Method == http.MethodGet {
		writeLocalJSON(w, http.StatusOK, map[string]any{
			"name": "logo-studio-order-helper", "protocol": 1, "version": localHelperVersion,
			"platform": "Windows", "session": h.session,
			"capabilities": []string{"order-text-and-files", "logo-plt-filename", "user-staged-paste"},
		})
		return
	}
	if r.URL.Path != "/v1/copy" || r.Method != http.MethodPost {
		localError(w, http.StatusMethodNotAllowed, "此接口不支持该请求方法")
		return
	}
	tokens := r.Header.Values("X-Logo-Studio-Session")
	if h.session == "" || len(tokens) != 1 || subtle.ConstantTimeCompare([]byte(tokens[0]), []byte(h.session)) != 1 {
		localError(w, http.StatusForbidden, "请从工作台重新连接本机助手")
		return
	}
	contentTypes := r.Header.Values("Content-Type")
	mediaType, _, contentErr := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if len(contentTypes) != 1 || contentErr != nil || mediaType != "application/json" {
		localError(w, http.StatusUnsupportedMediaType, "请求必须为 JSON")
		return
	}
	if !h.busy.CompareAndSwap(false, true) {
		localError(w, http.StatusServiceUnavailable, "正在复制另一个订单，请稍候重试")
		return
	}
	defer h.busy.Store(false)
	r.Body = http.MaxBytesReader(w, r.Body, maximumCopyBody)
	data, err := io.ReadAll(r.Body)
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			localError(w, http.StatusRequestEntityTooLarge, "交接内容过大")
		} else {
			localError(w, http.StatusBadRequest, "无法读取交接请求")
		}
		return
	}
	packet, err := parseHandoffPacket(data)
	if err != nil {
		localError(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	if r.Context().Err() != nil {
		return
	}
	if h.copy == nil {
		localError(w, http.StatusServiceUnavailable, "剪贴板处理程序尚未就绪")
		return
	}
	result, err := h.copy(packet)
	if err != nil {
		localError(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	if !validCopyResult(packet, result) {
		localError(w, http.StatusUnprocessableEntity, "订单文字或附件复制不完整")
		return
	}
	writeLocalJSON(w, http.StatusOK, struct {
		OK bool `json:"ok"`
		copyResult
	}{OK: true, copyResult: result})
}

func parseHandoffPacket(data []byte) (handoffPacket, error) {
	var empty handoffPacket
	if !utf8.Valid(data) {
		return empty, errors.New("交接请求编码无效")
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	first, err := decoder.Token()
	if err != nil || first != json.Delim('{') {
		return empty, errors.New("交接请求必须为 JSON 对象")
	}
	fields := make(map[string]json.RawMessage)
	for decoder.More() {
		token, err := decoder.Token()
		name, valid := token.(string)
		if err != nil || !valid {
			return empty, errors.New("交接请求格式无效")
		}
		if _, exists := fields[name]; exists {
			return empty, errors.New("交接请求包含重复字段")
		}
		switch name {
		case "orderNo", "revision", "orderText", "pltFilename", "proof", "plt", "stagePaste":
		default:
			return empty, errors.New("交接请求包含未知字段")
		}
		var raw json.RawMessage
		if err := decoder.Decode(&raw); err != nil {
			return empty, errors.New("交接请求格式无效")
		}
		fields[name] = raw
	}
	if _, err := decoder.Token(); err != nil {
		return empty, errors.New("交接请求格式无效")
	}
	var trailing any
	if decoder.Decode(&trailing) != io.EOF {
		return empty, errors.New("交接请求包含额外内容")
	}
	readString := func(name string) (string, error) {
		var value *string
		if raw, exists := fields[name]; !exists || !validJSONStringUnicode(raw) || json.Unmarshal(raw, &value) != nil || value == nil {
			return "", errors.New("交接字段缺失或类型无效")
		}
		return *value, nil
	}
	var packet handoffPacket
	if packet.OrderNo, err = readString("orderNo"); err != nil {
		return empty, err
	}
	if utf8.RuneCountInString(packet.OrderNo) > 200 {
		return empty, errors.New("订单编号过长")
	}
	var revision *int64
	if json.Unmarshal(fields["revision"], &revision) != nil || revision == nil || *revision <= 0 || *revision > 9007199254740991 || uint64(*revision) > uint64(^uint(0)>>1) {
		return empty, errors.New("订单版本无效")
	}
	packet.Revision = int(*revision)
	if packet.OrderText, err = readString("orderText"); err != nil {
		return empty, err
	}
	if len(packet.OrderText) > 60000 {
		return empty, errors.New("订单文字过长")
	}
	if packet.PLTFilename, err = readString("pltFilename"); err != nil {
		return empty, err
	}
	if !validPLTFilename(packet.PLTFilename) {
		return empty, errors.New("LOGO 的 PLT 文件名无效")
	}
	if packet.PLT, err = readString("plt"); err != nil {
		return empty, err
	}
	if len(packet.PLT) > maximumPLTBytes || !strings.HasPrefix(packet.PLT, "IN;") || strings.IndexFunc(packet.PLT, func(r rune) bool { return unicode.IsControl(r) && r != '\r' && r != '\n' && r != '\t' }) >= 0 {
		return empty, errors.New("PLT 生产轮廓格式无效或过大")
	}
	proof, err := readString("proof")
	if err != nil {
		return empty, err
	}
	const prefix = "data:image/png;base64,"
	if !strings.HasPrefix(proof, prefix) || len(proof)-len(prefix) > base64.StdEncoding.EncodedLen(maximumProofPNG) {
		return empty, errors.New("效果图必须为有效 PNG")
	}
	encoded := strings.TrimPrefix(proof, prefix)
	if strings.ContainsAny(encoded, "\r\n") {
		return empty, errors.New("效果图编码无效")
	}
	packet.ProofPNG, err = base64.StdEncoding.Strict().DecodeString(encoded)
	if err != nil || len(packet.ProofPNG) > maximumProofPNG {
		return empty, errors.New("效果图编码无效或过大")
	}
	config, err := png.DecodeConfig(bytes.NewReader(packet.ProofPNG))
	if err != nil || config.Width <= 0 || config.Height <= 0 || config.Width > 10000 || config.Height > 10000 || int64(config.Width)*int64(config.Height) > 24000000 {
		return empty, errors.New("效果图尺寸无效或过大")
	}
	if _, err = png.Decode(bytes.NewReader(packet.ProofPNG)); err != nil {
		return empty, errors.New("效果图 PNG 内容无效")
	}
	if raw, exists := fields["stagePaste"]; exists {
		var staged *bool
		if json.Unmarshal(raw, &staged) != nil || staged == nil {
			return empty, errors.New("粘贴设置格式无效")
		}
		packet.StagePaste = *staged
	}
	return packet, nil
}

// encoding/json replaces lone UTF-16 surrogates with U+FFFD. Reject those
// inputs instead of silently changing the supplied order text or filename.
func validJSONStringUnicode(raw []byte) bool {
	if len(raw) < 2 || raw[0] != '"' || raw[len(raw)-1] != '"' {
		return false
	}
	unit := func(start int) (uint16, bool) {
		if start+4 > len(raw)-1 {
			return 0, false
		}
		decoded, err := hex.DecodeString(string(raw[start : start+4]))
		if err != nil {
			return 0, false
		}
		return uint16(decoded[0])<<8 | uint16(decoded[1]), true
	}
	for i := 1; i < len(raw)-1; i++ {
		if raw[i] != '\\' {
			continue
		}
		i++
		if i >= len(raw)-1 {
			return false
		}
		if raw[i] != 'u' {
			continue
		}
		value, valid := unit(i + 1)
		if !valid || value >= 0xdc00 && value <= 0xdfff {
			return false
		}
		i += 4
		if value >= 0xd800 && value <= 0xdbff {
			if i+2 >= len(raw)-1 || raw[i+1] != '\\' || raw[i+2] != 'u' {
				return false
			}
			low, valid := unit(i + 3)
			if !valid || low < 0xdc00 || low > 0xdfff {
				return false
			}
			i += 6
		}
	}
	return true
}

func validPLTFilename(name string) bool {
	if name == "" || !utf8.ValidString(name) || len(name) > 164 || strings.TrimSpace(name) != name || !strings.HasSuffix(strings.ToLower(name), ".plt") {
		return false
	}
	for _, r := range name {
		if strings.ContainsRune("/\\:*?\"<>|", r) || unicode.IsControl(r) || r == 0x2028 || r == 0x2029 || (r >= 0x202a && r <= 0x202e) || (r >= 0x2066 && r <= 0x2069) {
			return false
		}
	}
	stem := name[:len(name)-4]
	if stem == "" || stem == "." || stem == ".." || strings.TrimSpace(stem) == "" {
		return false
	}
	device := strings.ToUpper(strings.TrimRight(strings.SplitN(stem, ".", 2)[0], " "))
	switch device {
	case "CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$":
		return false
	}
	if strings.HasPrefix(device, "COM") || strings.HasPrefix(device, "LPT") {
		last := device[3:]
		if len([]rune(last)) == 1 && strings.ContainsRune("123456789¹²³", []rune(last)[0]) {
			return false
		}
	}
	return true
}

func validCopyResult(packet handoffPacket, result copyResult) bool {
	if result.FileCount != 2 || len(result.Files) != 2 || result.TextCopied != (strings.TrimSpace(packet.OrderText) != "") {
		return false
	}
	if !((result.Files[0] == "效果确认.png" && result.Files[1] == packet.PLTFilename) || (result.Files[1] == "效果确认.png" && result.Files[0] == packet.PLTFilename)) {
		return false
	}
	switch result.StagedPasteStatus {
	case "ready", "permission-required", "unavailable", "not-needed":
		return true
	case "":
		return !packet.StagePaste
	default:
		return false
	}
}
