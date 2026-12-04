package main

import (
	"io"
	"io/fs"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestEmbeddedStaticFiles(t *testing.T) {
	site, err := fs.Sub(embedded, "site")
	if err != nil {
		t.Fatal(err)
	}
	handler := http.FileServer(http.FS(site))
	for url, marker := range map[string]string{
		"/":                            "<html",
		"/tools/gslb-json-export/":     "成员启停命令",
		"/shared/js/tools-registry.js": "gslb-json-export",
		"/sw.js":                       "CACHE_VERSION",
		"/manifest.webmanifest":        "工具箱",
	} {
		req := httptest.NewRequest(http.MethodGet, url, nil)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, req)
		if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), marker) {
			t.Errorf("%s: status=%d, expected marker %q", url, w.Code, marker)
		}
	}
	for _, url := range []string{"/.github/local-binary/main.go", "/.git/config", "/docs/local-server.md", "/api/dns/query"} {
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, url, nil))
		if w.Code != http.StatusNotFound {
			t.Errorf("%s: got status %d, want 404", url, w.Code)
		}
	}
}

func TestListenFallbackAndBrowserURL(t *testing.T) {
	busy, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer busy.Close()
	port := busy.Addr().(*net.TCPAddr).Port
	if port > 65515 {
		t.Skip("ephemeral port leaves no room for fallback")
	}
	chosen, err := listen("127.0.0.1", port)
	if err != nil {
		t.Fatal(err)
	}
	defer chosen.Close()
	addr := chosen.Addr().(*net.TCPAddr)
	if addr.Port <= port || !strings.HasPrefix(browserURL(addr), "http://127.0.0.1:") {
		t.Fatalf("browser URL should use bound local port, got %s", browserURL(addr))
	}
	if got := browserURL(&net.TCPAddr{IP: net.IPv6zero, Port: 8080}); got != "http://localhost:8080" {
		t.Fatalf("wildcard address should use localhost, got %s", got)
	}
}

func TestOpenBrowserLinux(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("tests Linux desktop detection and opener")
	}
	t.Setenv("DISPLAY", "")
	t.Setenv("WAYLAND_DISPLAY", "")
	if err := openBrowser("http://127.0.0.1:8080"); err == nil {
		t.Fatal("headless Linux should skip browser launch")
	}
	dir := t.TempDir()
	dst := filepath.Join(dir, "opened")
	t.Setenv("OUT", dst)
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("DISPLAY", ":123")
	if err := os.WriteFile(filepath.Join(dir, "xdg-open"), []byte("#!/bin/sh\nprintf '%s' \"$1\" > \"$OUT\"\n"), 0700); err != nil {
		t.Fatal(err)
	}
	url := "http://127.0.0.1:8089"
	if err := openBrowser(url); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(dst)
	if err != nil || string(data) != url {
		t.Fatalf("opener got %q, err=%v", data, err)
	}
}

func TestHTTPOverTCP(t *testing.T) {
	site, err := fs.Sub(embedded, "site")
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(http.FileServer(http.FS(site)))
	defer server.Close()
	client := &http.Client{Timeout: 3 * time.Second}
	res, err := client.Get(server.URL + "/index.html")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	body, err := io.ReadAll(res.Body)
	original, fileErr := fs.ReadFile(site, "index.html")
	if err != nil || fileErr != nil || res.StatusCode != http.StatusOK || string(body) != string(original) {
		t.Fatal("served HTML must match the embedded file")
	}
}
