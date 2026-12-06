' RoadDeck sans fenetre (journal : server\roaddeck.log). Pour l'arreter : Arreter-RoadDeck.bat
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = dir & "\server"
sh.Run "cmd /c .\run.cmd > roaddeck.log 2>&1", 0, False
