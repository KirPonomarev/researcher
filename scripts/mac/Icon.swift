import AppKit
let dir = URL(fileURLWithPath: CommandLine.arguments[1])
for size in [16,32,128,256,512] {
    for scale in [1,2] {
        let n = CGFloat(size * scale)
        let image = NSImage(size:NSSize(width:n,height:n))
        image.lockFocus()
        NSColor(srgbRed:0.098,green:0.278,blue:0.200,alpha:1).setFill()
        NSBezierPath(roundedRect:NSRect(x:n*0.07,y:n*0.07,width:n*0.86,height:n*0.86),xRadius:n*0.20,yRadius:n*0.20).fill()
        NSColor(srgbRed:0.92,green:0.96,blue:0.9,alpha:1).setFill()
        for i in 0...2 {
            NSBezierPath(roundedRect:NSRect(x:n*0.28,y:n*(0.61-0.14*CGFloat(i)),width:n*(0.44-0.10*CGFloat(i)),height:n*0.052),
                         xRadius:n*0.026,yRadius:n*0.026).fill()
        }
        image.unlockFocus()
        var rect = NSRect(x:0,y:0,width:n,height:n)
        let bitmap = NSBitmapImageRep(cgImage:image.cgImage(forProposedRect:&rect,context:nil,hints:nil)!)
        let name = "icon_\(size)x\(size)" + (scale == 2 ? "@2x" : "") + ".png"
        try bitmap.representation(using:.png,properties:[:])!.write(to:dir.appendingPathComponent(name))
    }
}
