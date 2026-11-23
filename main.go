package main

import (
	"embed"
	"log"

	"github.com/wailsapp/wails/v3/pkg/application"

	"mygit/internal/store"
)

//go:embed all:frontend/dist
var assets embed.FS

func main() {
	repoStore, err := store.NewDefaultStore()
	if err != nil {
		log.Fatal(err)
	}

	gitService := NewGitService(repoStore)

	app := application.New(application.Options{
		Name:        "mygit",
		Description: "Minimal read-only local Git GUI",
		Services: []application.Service{
			application.NewService(gitService),
		},
		Assets: application.AssetOptions{
			Handler: application.AssetFileServerFS(assets),
		},
		Mac: application.MacOptions{
			ApplicationShouldTerminateAfterLastWindowClosed: true,
		},
	})

	app.Window.NewWithOptions(application.WebviewWindowOptions{
		Title:     "mygit",
		Width:     1200,
		Height:    780,
		MinWidth:  840,
		MinHeight: 540,
		Mac: application.MacWindow{
			InvisibleTitleBarHeight: 28,
			TitleBar:                application.MacTitleBarHiddenInset,
		},
		BackgroundColour: application.NewRGB(255, 255, 255),
		URL:              "/",
	})

	if err := app.Run(); err != nil {
		log.Fatal(err)
	}
}
