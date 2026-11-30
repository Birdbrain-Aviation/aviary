// Package web holds the user interface for all four apps.
package web

import "embed"

//go:embed shared owl heron mockingbird crow companion
var FS embed.FS
