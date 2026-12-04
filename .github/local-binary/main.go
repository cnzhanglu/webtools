package main

import (
	"context"
	"embed"
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"runtime"
	"strconv"
	"syscall"
	"time"
)

// site is staged from the exact WebTools commit being built.
//
//go:embed all:site
var embedded embed.FS

var version = "dev"

func main() {
	host := flag.String("host", "127.0.0.1", "监听地址")
	port := flag.Int("port", 8080, "起始端口（占用时尝试后续端口；0 由系统分配）")
	open := flag.Bool("open", true, "启动后打开默认浏览器（--open=false 关闭）")
	showVersion := flag.Bool("version", false, "显示构建版本")
	flag.Parse()
	if *showVersion {
		fmt.Println(version)
		return
	}

	site, err := fs.Sub(embedded, "site")
	if err != nil {
		log.Fatal(err)
	}
	listener, err := listen(*host, *port)
	if err != nil {
		log.Fatal(err)
	}
	defer listener.Close()
	url := browserURL(listener.Addr().(*net.TCPAddr))
	fmt.Printf("WebTools %s: %s\n", version, url)
	if *open {
		go func() {
			if err := openBrowser(url); err != nil {
				log.Printf("未自动打开浏览器，请手动访问 %s（%v）", url, err)
			}
		}()
	}
	server := &http.Server{
		Handler:           http.FileServer(http.FS(site)),
		ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout:       60 * time.Second,
	}
	if err := server.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
}

func listen(host string, port int) (net.Listener, error) {
	if port < 0 || port > 65535 {
		return nil, fmt.Errorf("端口必须在 0–65535 之间")
	}
	var lastErr error
	for attempt := 0; attempt < 20 && port+attempt <= 65535; attempt++ {
		addr := net.JoinHostPort(host, strconv.Itoa(port+attempt))
		listener, err := net.Listen("tcp", addr)
		if err == nil {
			return listener, nil
		}
		if port == 0 || !addressInUse(err) {
			return nil, err
		}
		lastErr = err
	}
	return nil, fmt.Errorf("从端口 %d 开始未找到空闲端口: %w", port, lastErr)
}

func addressInUse(err error) bool {
	// Windows can return the Winsock error rather than POSIX EADDRINUSE.
	return errors.Is(err, syscall.EADDRINUSE) || (runtime.GOOS == "windows" && errors.Is(err, syscall.Errno(10048)))
}

func browserURL(addr *net.TCPAddr) string {
	host := addr.IP.String()
	if addr.IP.IsUnspecified() {
		host = "localhost"
	} else if addr.Zone != "" {
		host += "%25" + addr.Zone
	}
	return "http://" + net.JoinHostPort(host, strconv.Itoa(addr.Port))
}

func openBrowser(url string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	switch runtime.GOOS {
	case "darwin":
		return exec.CommandContext(ctx, "open", url).Run()
	case "windows":
		return exec.CommandContext(ctx, "rundll32.exe", "url.dll,FileProtocolHandler", url).Run()
	case "linux":
		if os.Getenv("DISPLAY") == "" && os.Getenv("WAYLAND_DISPLAY") == "" {
			return errors.New("未检测到图形桌面")
		}
		return exec.CommandContext(ctx, "xdg-open", url).Run()
	default:
		return fmt.Errorf("当前平台不支持自动打开浏览器：%s", runtime.GOOS)
	}
}
