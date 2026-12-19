import AppKit
let dir = URL(fileURLWithPath: CommandLine.arguments[1])
for size in [16,32,128,256,512] {
    for scale in [1,2] {
        let n = CGFloat(size * scale)
        let image = NSImage(size:NSSize(width:n,height:n))
        image.lockFocus()
        let paper = NSColor(srgbRed:252/255,green:247/255,blue:233/255,alpha:1)
        paper.setFill()
        NSBezierPath(roundedRect:NSRect(x:n*0.07,y:n*0.07,width:n*0.86,height:n*0.86),xRadius:n*0.20,yRadius:n*0.20).fill()
        // Same optical centre and joined handle as src/mark.svg.
        let transform = NSAffineTransform()
        transform.translateX(by:n/2,yBy:n/2)
        transform.scaleX(by:n*0.86/2048,yBy:-n*0.86/2048)
        transform.concat()
        func disc(_ radius:CGFloat, _ color:NSColor) {
            color.setFill()
            NSBezierPath(ovalIn:NSRect(x:-radius,y:-radius,width:2*radius,height:2*radius)).fill()
        }
        let handle = NSBezierPath(rect:NSRect(x:580,y:-82,width:336,height:164))
        handle.transform(using:AffineTransform(rotationByDegrees:45))
        NSColor.black.setFill()
        handle.fill()
        disc(640,.black)
        disc(524,paper)
        NSColor.black.setFill()
        for start in [CGFloat(-580),CGFloat(176)] {
            NSBezierPath(rect:NSRect(x:start,y:-30,width:404,height:60)).fill()
            NSBezierPath(rect:NSRect(x:-30,y:start,width:60,height:404)).fill()
        }
        disc(116,NSColor(srgbRed:1,green:0,blue:0,alpha:1))
        image.unlockFocus()
        var rect = NSRect(x:0,y:0,width:n,height:n)
        let bitmap = NSBitmapImageRep(cgImage:image.cgImage(forProposedRect:&rect,context:nil,hints:nil)!)
        let name = "icon_\(size)x\(size)" + (scale == 2 ? "@2x" : "") + ".png"
        try bitmap.representation(using:.png,properties:[:])!.write(to:dir.appendingPathComponent(name))
    }
}
