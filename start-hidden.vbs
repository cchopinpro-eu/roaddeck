' Lance le serveur RoadDeck en arriere-plan, sans fenetre (journal : server\roaddeck.log)
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = dir & "\server"
sh.Run "cmd /c .\run.cmd > roaddeck.log 2>&1", 0, False
