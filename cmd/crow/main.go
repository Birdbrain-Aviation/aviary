// Crow: a Monte Carlo design tool for rockets. It flies a rocket profile
// thousands of times with flight-day variation, scores it against your goals,
// and can improve the design by itself (iteration mode). All of its work runs
// in the browser window on the shared simulator; the host only stores files.
package main

import (
	"aviary/host"
	"aviary/web"
)

func main() {
	host.Run(host.Config{AppID: "crow", Name: "Crow", Port: 47740, Assets: web.FS, Width: 1480, Height: 940})
}
