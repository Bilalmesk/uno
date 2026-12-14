// Package web holds the compiled-in user interface.
package web

import "embed"

// FS contains the static UI served at the root path.
//
//go:embed all:static
var FS embed.FS
