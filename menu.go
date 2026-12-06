package main

import (
	"github.com/wailsapp/wails/v3/pkg/application"

	"gitnap/internal/store"
)

func showMenuError(app *application.App, title, message string) {
	if app == nil {
		return
	}
	app.Dialog.Error().SetTitle(title).SetMessage(message).Show()
}

func buildApplicationMenu(app *application.App, repoStore *store.Store) (*application.Menu, func(hasActiveRepo bool)) {
	menu := application.NewMenu()
	menu.AddRole(application.AppMenu)
	menu.AddRole(application.FileMenu)
	menu.AddRole(application.EditMenu)
	menu.AddRole(application.ViewMenu)

	repoMenu := menu.AddSubmenu("Repository")

	menu.AddRole(application.WindowMenu)
	menu.AddRole(application.HelpMenu)

	runRepoAction := func(title string, fn func(string) error) {
		go func() {
			cfg, err := repoStore.Load()
			if err != nil {
				showMenuError(app, title, err.Error())
				return
			}
			if err := fn(cfg.ActiveRepo); err != nil {
				showMenuError(app, title, err.Error())
			}
		}()
	}

	openTerminalItem := repoMenu.Add("Open in Terminal").
		SetAccelerator("ctrl+`").
		OnClick(func(_ *application.Context) {
			runRepoAction("Open in Terminal", openInTerminal)
		})

	showFinderItem := repoMenu.Add("Show in Finder").
		SetAccelerator("cmd+shift+f").
		OnClick(func(_ *application.Context) {
			runRepoAction("Show in Finder", showInFinder)
		})

	openVSCodeItem := repoMenu.Add("Open in Visual Studio Code").
		SetAccelerator("cmd+shift+a").
		OnClick(func(_ *application.Context) {
			runRepoAction("Open in Visual Studio Code", openInVSCode)
		})

	openRemoteItem := repoMenu.Add("Open in Remote").
		SetAccelerator("cmd+shift+o").
		OnClick(func(_ *application.Context) {
			runRepoAction("Open in Remote", openInRemote)
		})

	syncEnabled := func(hasActiveRepo bool) {
		openTerminalItem.SetEnabled(hasActiveRepo)
		showFinderItem.SetEnabled(hasActiveRepo)
		openVSCodeItem.SetEnabled(hasActiveRepo)
		openRemoteItem.SetEnabled(hasActiveRepo)
	}

	return menu, syncEnabled
}
